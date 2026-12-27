import { Dispatch } from 'redux';
import { Mutex } from 'async-mutex';
import Logger from '@joplin/utils/Logger';
import ItemChange from '../../models/ItemChange';
import Note from '../../models/Note';
import Resource from '../../models/Resource';
import { checkIfItemCanBeChanged, ItemSlice } from '../../models/utils/readOnly';
import shim from '../../shim';
import { _, _n } from '../../locale';
import { NoteEntity, ResourceEntity, ResourceOcrStatus } from '../database/types';
import EncryptionService, { isValidHeaderIdentifier } from '../e2ee/EncryptionService';
import NoteLockService from './NoteLockService';
import NoteLockNote from './NoteLockNote';
import NoteLockSession from './NoteLockSession';
import ResourceService from '../ResourceService';
import type { DecryptedNoteLockKey } from './NoteLockKey';

const logger = Logger.create('NoteLockResource');

// The header is the identifier, the metadata size and 34 characters of metadata, so 64 covers it.
const readFileStart = async (path: string) => {
	const handle = await shim.fsDriver().open(path, 'r');
	try {
		return await shim.fsDriver().readFileChunk(handle, 64, 'ascii') ?? '';
	} finally {
		await shim.fsDriver().close(handle);
	}
};

const fileHasNoteLockHeader = async (path: string) => {
	return isValidHeaderIdentifier((await readFileStart(path)).substring(0, 5), false, true);
};

// A locked note's body is encrypted, so its attachment ids come from extracted_resource_ids.
const linkedResourceIds = async (noteId: string) => {
	const note = await Note.load(noteId, { fields: ['id', 'is_locked', 'body', 'extracted_resource_ids'] });
	if (!note) return { note: null as NoteEntity, resourceIds: [] as string[] };
	const resourceIds = NoteLockNote.isLocked(note) ? Note.unserializeExtractedResourceIds(note.extracted_resource_ids) : Note.linkedItemIds(note.body);
	return { note, resourceIds };
};

const downloadedResources = async (resourceIds: string[], isLocked: boolean) => {
	if (!resourceIds.length) return [];
	const resources: ResourceEntity[] = await Resource.modelSelectAll(`
		SELECT id, mime, file_extension, share_id FROM resources
		WHERE id IN (${Resource.escapeIdsForSql(resourceIds)}) AND is_locked = ? AND encryption_blob_encrypted = 0
	`, [isLocked ? 1 : 0]);
	const output: ResourceEntity[] = [];
	for (const resource of resources) {
		// A file that is not downloaded yet is handled by a later save of the note.
		if ((await Resource.localState(resource)).fetch_status === Resource.FETCH_STATUS_DONE) output.push(resource);
	}
	return output;
};

// Attachments that another note with the given lock state also uses.
const usedByOtherNotes = async (resourceIds: string[], noteId: string, otherNoteIsLocked: boolean) => {
	if (!resourceIds.length) return [];
	// The associations are otherwise only indexed before a sync or by the maintenance run, so a recent edit would be missed.
	await ResourceService.instance().indexNoteResources();
	const rows = await Resource.db().selectAll(`
		SELECT DISTINCT nr.resource_id FROM note_resources nr
		INNER JOIN notes n ON n.id = nr.note_id
		WHERE nr.is_associated = 1 AND n.is_locked = ? AND n.deleted_time = 0 AND nr.note_id != ? AND nr.resource_id IN (${Resource.escapeIdsForSql(resourceIds)})
	`, [otherNoteIsLocked ? 1 : 0, noteId]);
	return rows.map(r => r.resource_id as string);
};

// The web file system cannot move a file, so there the new file is copied over the old one.
const replaceFile = async (srcPath: string, destPath: string) => {
	if (shim.mobilePlatform() !== 'web') return shim.fsDriver().move(srcPath, destPath);
	await shim.fsDriver().copy(srcPath, destPath);
	await shim.fsDriver().remove(srcPath);
};

// The file is written first and the row after, so an interrupted run leaves an encrypted file
// with is_locked = 0, which the header check picks up on the next run.
const saveLockState = async (resource: ResourceEntity, isLocked: boolean, transform: (srcPath: string, destPath: string)=> Promise<unknown>) => {
	// Saving the row of a read-only attachment fails, so its file must not be replaced before that.
	checkIfItemCanBeChanged(Resource.modelType(), ItemChange.SOURCE_UNSPECIFIED, resource as ItemSlice, Resource.syncShareCache);
	if (isLocked) await NoteLockResource.beforeLock(resource.id);
	const path = Resource.fullPath(resource);
	if (await fileHasNoteLockHeader(path) !== isLocked) {
		const tempPath = `${path}.tmp`;
		const blobUpdatedTime = async () => (await Resource.load(resource.id, { fields: ['blob_updated_time'] }))?.blob_updated_time;
		const timeBefore = await blobUpdatedTime();
		await transform(path, tempPath);
		// A sync may have brought a newer version of the file meanwhile. It is kept as it is, and shown as not matching its note.
		if (await blobUpdatedTime() !== timeBefore) {
			await shim.fsDriver().remove(tempPath);
			return;
		}
		await replaceFile(tempPath, path);
	}

	const now = Date.now();
	await Resource.save({
		id: resource.id,
		is_locked: isLocked ? 1 : 0,
		size: (await shim.fsDriver().stat(path)).size,
		updated_time: now,
		blob_updated_time: now,
		// Recognised text can hold the same data as the file, so it goes with the lock, and the
		// todo status lets OCR run again once the lock is removed. A locked attachment also leaves
		// any share; the share code puts it back once the lock is removed.
		...(isLocked ? { ocr_text: '', ocr_details: '', ocr_error: '', ocr_status: ResourceOcrStatus.Todo, share_id: '', is_shared: 0 } : {}),
	}, { autoTimestamp: false });
	// Search only re-indexes attachments that have text, so its copy is removed here.
	if (isLocked) await Resource.removeFromSearchIndex(resource.id);
};

// Brings the attachments of a note in line with its lock state. Locking skips the ones an unlocked
// note also uses. Removing the lock decrypts all of them, even the ones other locked notes use.
// Returns how many could not be changed.
const updateNoteResources = async (noteId: string, key: DecryptedNoteLockKey) => {
	const { note, resourceIds } = await linkedResourceIds(noteId);
	if (!note) return 0;
	const isLocked = NoteLockNote.isLocked(note);

	let resources = await downloadedResources(resourceIds, !isLocked);
	if (isLocked) {
		const sharedIds = await usedByOtherNotes(resources.map(r => r.id), note.id, false);
		resources = resources.filter(r => !sharedIds.includes(r.id));
	}
	if (!resources.length) return 0;

	let failed = 0;
	await NoteLockService.withDecryptedKey(async scoped => {
		for (const resource of resources) {
			try {
				await saveLockState(resource, isLocked, isLocked ? scoped.encryptFile : scoped.decryptFile);
			} catch (error) {
				logger.warn(`Could not ${isLocked ? 'lock' : 'remove the lock from'} attachment ${resource.id}:`, error);
				failed++;
			}
		}
	}, key);
	return failed;
};

export default class NoteLockResource {

	// Set by each app to its store's dispatch, for the banner and the notification of a failed cleanup.
	public static dispatch: Dispatch = (action => action) as Dispatch;

	// Set by the desktop app's attachment edit watcher: an attachment open in an external app would have its plain edits
	// saved back over the locked file, so it stops watching it first, saving its pending edits while it is still plain.
	public static beforeLock: (resourceId: string)=> Promise<void> = async () => {};

	// One run at a time, so two notes sharing an attachment never write its file together.
	private static mutex_ = new Mutex();
	private static pending_ = 0;

	private static async run_<T>(task: ()=> Promise<T>) {
		this.pending_++;
		if (this.pending_ === 1) this.dispatch({ type: 'NOTE_LOCK_RESOURCE_CHANGE_RUNNING_SET', value: true });
		try {
			return await this.mutex_.runExclusive(task);
		} finally {
			this.pending_--;
			if (this.pending_ === 0) this.dispatch({ type: 'NOTE_LOCK_RESOURCE_CHANGE_RUNNING_SET', value: false });
		}
	}

	public static async update(noteId: string, key: DecryptedNoteLockKey = null) {
		key = key ?? NoteLockSession.instance().decryptedKey();
		return this.run_(() => updateNoteResources(noteId, key));
	}

	// Locks or removes the lock from one attachment, in every note that uses it, for when its lock does not match its
	// note's. The session must be unlocked.
	public static async setLockState(resourceId: string, isLocked: boolean) {
		const key = NoteLockSession.instance().decryptedKey();
		await this.run_(async () => {
			const resource: ResourceEntity = await Resource.load(resourceId);
			if (!resource || !!resource.is_locked === isLocked) return;
			if (!(await Resource.isReady(resource))) throw new Error(_('This attachment is not downloaded or not decrypted yet'));
			// Locked with a key replaced by a password reset.
			if (!isLocked && (await this.fileHeader(resource)).masterKeyId !== key.id) throw new Error(_('This attachment could not be unlocked. If it was locked prior to a password reset, the content is no longer recoverable'));
			await NoteLockService.withDecryptedKey(scoped => saveLockState(resource, isLocked, isLocked ? scoped.encryptFile : scoped.decryptFile), key);
		});
	}

	// Resolves once the runs started so far are done, for work that reads the attachment files.
	public static async idle() {
		await this.mutex_.runExclusive(() => {});
	}

	// Runs after the note itself is saved, with the banner showing until it is done. Quitting
	// before then leaves the attachments in the old state until the note is locked or unlocked again.
	public static updateInBackground(noteId: string, key: DecryptedNoteLockKey) {
		void (async () => {
			try {
				const failed = await this.update(noteId, key);
				if (failed) await shim.showErrorDialog(_n('%d attachment could not be updated to match the note lock.', '%d attachments could not be updated to match the note lock.', failed, failed));
			} catch (error) {
				logger.error(`Could not update the attachments of note ${noteId}:`, error);
				await shim.showErrorDialog(error.message);
			}
		})();
	}

	// The id of the key a locked attachment's file is encrypted with.
	public static async fileHeader(resource: ResourceEntity) {
		return EncryptionService.instance().decodeHeaderString(await readFileStart(Resource.fullPath(resource)), true);
	}

	// For work that needs the plain file of a locked attachment, such as an export, without unlocking it.
	public static async decryptFile(resource: ResourceEntity, destPath: string, key: DecryptedNoteLockKey) {
		await NoteLockService.withDecryptedKey(scoped => scoped.decryptFile(Resource.fullPath(resource), destPath), key);
	}

	// Re-encrypts the file of a locked attachment with another key, as for a key migration or an import from
	// another profile.
	public static async changeFileKey(resource: ResourceEntity, fromKey: DecryptedNoteLockKey, toKey: DecryptedNoteLockKey) {
		await this.mutex_.runExclusive(async () => {
			const path = Resource.fullPath(resource);
			const plainPath = `${path}.plain.tmp`;
			const tempPath = `${path}.tmp`;
			try {
				await this.decryptFile(resource, plainPath, fromKey);
				await NoteLockService.withDecryptedKey(scoped => scoped.encryptFile(plainPath, tempPath), toKey);
			} finally {
				await shim.fsDriver().remove(plainPath);
			}
			await replaceFile(tempPath, path);
		});
	}

	// For the confirmations before a note's lock changes: locking skips attachments an unlocked note
	// uses, and removing the lock also removes it from attachments that other locked notes use.
	public static async sharedResourceCount(noteId: string, isLocking: boolean) {
		const { resourceIds } = await linkedResourceIds(noteId);
		const affectedIds = (await downloadedResources(resourceIds, !isLocking)).map(r => r.id);
		return (await usedByOtherNotes(affectedIds, noteId, !isLocking)).length;
	}
}
