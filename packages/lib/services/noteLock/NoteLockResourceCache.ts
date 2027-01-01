import Logger from '@joplin/utils/Logger';
import { Semaphore } from 'async-mutex';
import eventManager, { EventName } from '../../eventManager';
import { _ } from '../../locale';
import Resource from '../../models/Resource';
import Setting from '../../models/Setting';
import shim from '../../shim';
import uuid from '../../uuid';
import { ResourceEntity } from '../database/types';
import { ToastType } from '../plugins/api/types';
import NoteLockResource from './NoteLockResource';
import NoteLockService from './NoteLockService';
import isNoteLockEnabled from './isNoteLockEnabled';

const logger = Logger.create('NoteLockResourceCache');

// Inside the resource directory, since the mobile viewers can only read files from there.
const cacheDirName = 'locked-cache';

// How many attachments are decrypted at the same time for a note that shows them.
const maxBackgroundLoads = 4;

interface DecryptedCopy {
	// Relative to the resource directory, which the viewers use as their base.
	relativePath: string;
	// The blob version the copy was made from, so a changed file is decrypted again.
	blobUpdatedTime: number;
}

// Decrypted copies of locked attachments, so the viewers and editors can show them. A copy is made when a note
// shows the attachment, kept for when the note is opened again, and removed when the session locks.
export default class NoteLockResourceCache {

	private static copies_: Record<string, DecryptedCopy> = {};
	private static loading_: Record<string, Promise<string>> = {};
	private static queued_ = new Set<string>();
	private static slots_ = new Semaphore(maxBackgroundLoads);
	// The blob versions that could not be decrypted, which are only tried again when a note is opened again.
	private static failed_: Record<string, number> = {};
	// Bumped to abandon the files being decrypted, when the note is left or the session locks. Each generation writes to
	// its own directory, so a new decryption never waits for an abandoned one or writes to the same file.
	private static generation_ = 0;
	// Each unlocked session has its own directory. The name is never used again, not even after a restart, so what a
	// failed removal leaves behind is not mistaken for the copies of a later session.
	private static sessionDir_: string = null;
	private static removal_: Promise<void> = null;

	// Copies left by a failed removal, or by a run that ended without removing them, are removed at startup.
	public static async initialize() {
		eventManager.on(EventName.NoteLockSessionChange, event => {
			if (!event.unlocked) void this.clear();
		});
		await this.removeDir_(cacheDirName, true);
	}

	// The copy of a locked attachment, or undefined when it is not decrypted.
	public static relativePath(resource: ResourceEntity) {
		const copy = this.copies_[resource.id];
		return copy?.blobUpdatedTime === resource.blob_updated_time ? copy.relativePath : undefined;
	}

	public static path(resource: ResourceEntity) {
		const relativePath = this.relativePath(resource);
		return relativePath ? `${Setting.value('resourceDir')}/${relativePath}` : undefined;
	}

	// Changes the paths of the copies in a text to those of the attachments themselves.
	public static toResourcePaths(text: string) {
		return text.replace(new RegExp(`/${cacheDirName}/\\w+/\\d+/(?=\\w{32}\\b)`, 'g'), '/');
	}

	// Decrypts the file of a locked attachment, or reuses the copy made before. The session must be unlocked.
	public static async load(resource: ResourceEntity): Promise<string> {
		const path = this.path(resource);
		if (path) return path;
		this.loading_[resource.id] ??= this.decrypt_(resource);
		return this.loading_[resource.id];
	}

	public static hasFailed(resource: ResourceEntity) {
		return this.failed_[resource.id] === resource.blob_updated_time;
	}

	// For an attachment that a note shows. The event follows however it ends, so the viewers show its copy or that it
	// failed, or, when it was abandoned because another viewer was left, start it again.
	public static async loadInBackground(resource: ResourceEntity) {
		if (this.queued_.has(resource.id)) return;
		this.queued_.add(resource.id);
		const generation = this.generation_;
		const isCancelled = () => this.generation_ !== generation;
		try {
			await this.slots_.runExclusive(async () => {
				if (!isCancelled()) await this.load(resource);
			});
		} catch (error) {
			logger.info(`Could not decrypt attachment ${resource.id}:`, error);
			if (!isCancelled()) this.failed_[resource.id] = resource.blob_updated_time;
		}
		if (!isCancelled()) this.queued_.delete(resource.id);
		eventManager.emit(EventName.NoteLockResourceDecrypted, { id: resource.id });
	}

	private static async decrypt_(resource: ResourceEntity) {
		const generation = this.generation_;
		const isCancelled = () => this.generation_ !== generation;
		try {
			return await NoteLockService.withDecryptedKey(async scoped => {
				this.sessionDir_ ??= `${cacheDirName}/${uuid.createNano()}`;
				const relativeDir = `${this.sessionDir_}/${generation}`;
				const relativePath = `${relativeDir}/${Resource.filename(resource)}`;
				const path = `${Setting.value('resourceDir')}/${relativePath}`;
				await shim.fsDriver().mkdir(`${Setting.value('resourceDir')}/${relativeDir}`);
				await scoped.decryptFile(Resource.fullPath(resource), path, isCancelled);
				if (isCancelled()) {
					await shim.fsDriver().remove(path);
					throw new Error('Note lock decryption was cancelled');
				}
				this.copies_[resource.id] = { relativePath, blobUpdatedTime: resource.blob_updated_time };
				return path;
			});
		} finally {
			if (!isCancelled()) delete this.loading_[resource.id];
		}
	}

	// The file to open, save or share: for a locked attachment its decrypted copy, which needs the session unlocked.
	public static async plainPath(resource: ResourceEntity) {
		if (isNoteLockEnabled() && resource.is_locked) return this.load(resource);
		return Resource.fullPath(resource);
	}

	// For when a note is left: its attachments stop decrypting, and the finished copies are kept.
	public static cancelLoading() {
		this.generation_++;
		this.loading_ = {};
		this.queued_.clear();
		this.failed_ = {};
		// The abandoned ones keep their slots, since one may never finish.
		this.slots_ = new Semaphore(maxBackgroundLoads);
	}

	// Run when the session locks and when the app quits. It does not wait for the files being decrypted, since one may
	// never finish. Resolves once the removal succeeded or failed, including one already started for the same session.
	public static async clear({ showError = true } = {}) {
		this.cancelLoading();
		this.copies_ = {};
		if (this.sessionDir_) this.removal_ = this.removeDir_(this.sessionDir_, showError);
		this.sessionDir_ = null;
		return this.removal_;
	}

	private static async removeDir_(relativeDir: string, showError: boolean) {
		try {
			await shim.fsDriver().remove(`${Setting.value('resourceDir')}/${relativeDir}`);
		} catch (error) {
			logger.error('Could not remove the decrypted attachments:', error);
			if (!showError) return;
			NoteLockResource.dispatch({
				type: 'TOAST_SHOW',
				value: {
					message: _('Some decrypted attachments could not be removed. Restart Joplin to retry removing decrypted attachments.'),
					type: ToastType.Error,
				},
			});
		}
	}
}
