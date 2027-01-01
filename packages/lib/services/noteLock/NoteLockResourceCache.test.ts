import Note from '../../models/Note';
import Resource from '../../models/Resource';
import Setting from '../../models/Setting';
import shim from '../../shim';
import { basename, dirname } from '../../path-utils';
import { msleep } from '@joplin/utils/time';
import Logger from '@joplin/utils/Logger';
import eventManager, { EventName } from '../../eventManager';
import { encryptionService, fileContentEqual, setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ResourceEntity } from '../database/types';
import EncryptionService from '../e2ee/EncryptionService';
import attachedResources from '../../utils/attachedResources';
import NoteLockKey from './NoteLockKey';
import NoteLockResource from './NoteLockResource';
import NoteLockResourceCache from './NoteLockResourceCache';
import NoteLockService from './NoteLockService';
import NoteLockSession from './NoteLockSession';
import noteLockResourceInfos from './noteLockResourceInfos';
import ResourceEditWatcher from '../ResourceEditWatcher';

// A locked note with an attachment, as left by the note screen's save and the background run after it.
const lockedNoteWithAttachment = async (otherResourceId = '') => {
	const note = await shim.attachFileToNote(await Note.save({ title: 'note' }), `${supportDir}/photo.jpg`);
	await Note.save({ ...await Note.load(note.id, { useNoteLock: true }), is_locked: 1 }, { useNoteLock: true });
	await NoteLockResource.update(note.id);
	const resource: ResourceEntity = await Resource.load((await Resource.all()).find(r => r.id !== otherResourceId).id);
	return { note: await Note.load(note.id), resource };
};

// The next decryption waits until it is released, which may be never. It then goes on as usual.
const holdNextDecryption = () => {
	let release: ()=> void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const realDecryptFile = NoteLockService.prototype.decryptFile;
	jest.spyOn(NoteLockService.prototype, 'decryptFile').mockImplementationOnce(async function(this: NoteLockService, ...args: Parameters<NoteLockService['decryptFile']>) {
		await gate;
		return realDecryptFile.apply(this, args);
	});
	return release;
};

const failNextRemoval = () => {
	jest.spyOn(shim.fsDriver(), 'remove').mockImplementationOnce(async () => { throw new Error('EBUSY'); });
};

const cacheDir = () => `${Setting.value('resourceDir')}/locked-cache`;

const restartMessage = 'Some decrypted attachments could not be removed. Restart Joplin to retry removing decrypted attachments.';

describe('NoteLockResourceCache', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		NoteLockKey.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockService.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		Setting.setValue('featureFlag.noteLock', true);
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		await NoteLockResourceCache.clear();
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('should decrypt a locked attachment to a copy inside the resource directory, and reuse it', async () => {
		const { resource } = await lockedNoteWithAttachment();
		expect(resource.is_locked).toBe(1);
		expect(NoteLockResourceCache.path(resource)).toBeUndefined();

		const path = await NoteLockResourceCache.load(resource);

		expect(NoteLockResourceCache.path(resource)).toBe(path);
		expect(path).toBe(`${Setting.value('resourceDir')}/${NoteLockResourceCache.relativePath(resource)}`);
		expect(fileContentEqual(path, `${supportDir}/photo.jpg`)).toBe(true);
		expect(fileContentEqual(Resource.fullPath(resource), `${supportDir}/photo.jpg`)).toBe(false);
		const decryptFile = jest.spyOn(NoteLockService.prototype, 'decryptFile');
		expect(await NoteLockResourceCache.load(resource)).toBe(path);
		expect(decryptFile).not.toHaveBeenCalled();
	});

	it('should give the plain file to open, save or share, and need the session for a locked one', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const plain = await shim.createResourceFromPath(`${supportDir}/photo.jpg`);

		expect(await NoteLockResourceCache.plainPath(plain)).toBe(Resource.fullPath(plain));
		expect(fileContentEqual(await NoteLockResourceCache.plainPath(resource), `${supportDir}/photo.jpg`)).toBe(true);

		NoteLockSession.instance().lock();
		await NoteLockResourceCache.clear();
		await expect(NoteLockResourceCache.plainPath(resource)).rejects.toThrow();
	});

	it('should remove the copies when the session locks', async () => {
		await NoteLockResourceCache.initialize();
		const { resource } = await lockedNoteWithAttachment();
		const path = await NoteLockResourceCache.load(resource);

		NoteLockSession.instance().lock();
		for (let i = 0; i < 50 && await shim.fsDriver().exists(path); i++) await msleep(20);

		expect(await shim.fsDriver().exists(path)).toBe(false);
		expect(NoteLockResourceCache.path(resource)).toBeUndefined();
	});

	it('should stop offering every copy as soon as the session locks, and leave no plain file once a slow decryption goes on', async () => {
		const { resource: done } = await lockedNoteWithAttachment();
		const { resource: slow } = await lockedNoteWithAttachment(done.id);
		await NoteLockResourceCache.load(done);
		const release = holdNextDecryption();
		const slowLoading = NoteLockResourceCache.load(slow);

		NoteLockSession.instance().lock();
		const cleared = NoteLockResourceCache.clear();

		const infos = noteLockResourceInfos(await attachedResources(`![](:/${done.id}) ![](:/${slow.id})`), true);
		expect(infos[done.id].noteLock.path).toBeUndefined();
		expect(infos[slow.id].noteLock.path).toBeUndefined();
		await cleared;
		release();
		await expect(slowLoading).rejects.toThrow('Note lock decryption was cancelled');
		expect(await shim.fsDriver().readDirStats(cacheDir())).toEqual([]);
	});

	it('should remove the copies and show the attachment in the next session while an old decryption is stuck', async () => {
		const { resource: done } = await lockedNoteWithAttachment();
		const { resource: stuck } = await lockedNoteWithAttachment(done.id);
		const donePath = await NoteLockResourceCache.load(done);
		holdNextDecryption();
		void NoteLockResourceCache.load(stuck);

		NoteLockSession.instance().lock();
		await NoteLockResourceCache.clear();
		expect(await shim.fsDriver().exists(donePath)).toBe(false);

		await NoteLockSession.instance().unlock('123456');
		expect(fileContentEqual(await NoteLockResourceCache.load(stuck), `${supportDir}/photo.jpg`)).toBe(true);
	});

	it('should not open an attachment read-only when the session locks while it is decrypted', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const openItem = jest.fn();
		ResourceEditWatcher.instance().initialize(new Logger(), () => {}, openItem, () => 'main');
		const release = holdNextDecryption();
		const opening = ResourceEditWatcher.instance().openAsReadOnly(resource.id);
		for (let i = 0; i < 50 && !jest.mocked(NoteLockService.prototype.decryptFile).mock.calls.length; i++) await msleep(10);

		NoteLockSession.instance().lock();
		await NoteLockResourceCache.clear();
		release();

		await expect(opening).rejects.toThrow('Note lock decryption was cancelled');
		expect(openItem).not.toHaveBeenCalled();
	});

	test.each([
		['before it is copied', 'findUniqueFilename'],
		['while it is copied', 'copy'],
	] as const)('should not open or keep a read-only copy when the session locks %s', async (_case, method) => {
		await NoteLockResourceCache.initialize();
		const { resource } = await lockedNoteWithAttachment();
		await NoteLockResourceCache.load(resource);
		const openItem = jest.fn();
		ResourceEditWatcher.instance().initialize(new Logger(), () => {}, openItem, () => 'main');
		const fsDriver = shim.fsDriver();
		const realMethod = fsDriver[method].bind(fsDriver) as (...args: unknown[])=> Promise<string>;
		jest.spyOn(fsDriver, method).mockImplementationOnce(async (...args: unknown[]) => {
			const result = await realMethod(...args);
			// As if the removal of the decrypted files had failed.
			failNextRemoval();
			NoteLockSession.instance().lock();
			return result;
		});

		await expect(ResourceEditWatcher.instance().openAsReadOnly(resource.id)).rejects.toThrow('Note lock decryption was cancelled');

		expect(openItem).not.toHaveBeenCalled();
		const files = (await fsDriver.readDirStats(cacheDir(), { recursive: true })).filter(stat => !stat.isDirectory());
		expect(files.map(stat => basename(stat.path))).toEqual([Resource.filename(resource)]);
	});

	it('should say to restart when the copies cannot be removed, except on exit, and never use that directory again', async () => {
		const dispatch = jest.spyOn(NoteLockResource, 'dispatch');
		const { resource } = await lockedNoteWithAttachment();
		const leftPath = await NoteLockResourceCache.load(resource);
		dispatch.mockClear();

		failNextRemoval();
		await NoteLockResourceCache.clear();
		expect(dispatch).toHaveBeenCalledWith({ type: 'TOAST_SHOW', value: { message: restartMessage, type: 'error' } });
		expect(await shim.fsDriver().exists(leftPath)).toBe(true);

		const nextPath = await NoteLockResourceCache.load(resource);
		expect(dirname(dirname(nextPath))).not.toBe(dirname(dirname(leftPath)));
		dispatch.mockClear();
		failNextRemoval();
		await NoteLockResourceCache.clear({ showError: false });
		expect(dispatch).not.toHaveBeenCalled();

		failNextRemoval();
		await NoteLockResourceCache.initialize();
		expect(dispatch).toHaveBeenCalledWith({ type: 'TOAST_SHOW', value: { message: restartMessage, type: 'error' } });
		await NoteLockResourceCache.initialize();
		expect(await shim.fsDriver().exists(cacheDir())).toBe(false);
	});

	it('should abandon a decryption when the note is left', async () => {
		const { resource } = await lockedNoteWithAttachment();

		const loading = NoteLockResourceCache.load(resource);
		NoteLockResourceCache.cancelLoading();

		await expect(loading).rejects.toThrow('Note lock decryption was cancelled');
		expect(NoteLockResourceCache.path(resource)).toBeUndefined();
	});

	it('should decrypt again when a note is opened again while its cancelled decryption is still running', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const release = holdNextDecryption();
		const first = NoteLockResourceCache.load(resource);
		NoteLockResourceCache.cancelLoading();
		const path = await NoteLockResourceCache.load(resource);
		release();

		await expect(first).rejects.toThrow('Note lock decryption was cancelled');
		expect(fileContentEqual(path, `${supportDir}/photo.jpg`)).toBe(true);
		expect(NoteLockResourceCache.path(resource)).toBe(path);
	});

	it('should tell the viewers how to show locked attachments and start decrypting them', async () => {
		const { note, resource } = await lockedNoteWithAttachment();
		const decrypted = new Promise<string>(resolve => eventManager.once(EventName.NoteLockResourceDecrypted, event => resolve(event.id)));

		const infos = noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), true);
		expect(infos[resource.id].noteLock).toEqual({ path: undefined, sessionLocked: false, failed: false, mismatch: false });
		expect(await decrypted).toBe(resource.id);
		expect(noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), true)[resource.id].noteLock.path).toBe(NoteLockResourceCache.relativePath(resource));

		// Shown in a note that is not locked, while the session is locked.
		NoteLockSession.instance().lock();
		await NoteLockResourceCache.clear();
		expect(noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), false)[resource.id].noteLock).toEqual({ path: undefined, sessionLocked: true, failed: false, mismatch: true });
		expect(note.is_locked).toBe(1);
	});

	it('should not decrypt an attachment that sync still has to decrypt', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const loadInBackground = jest.spyOn(NoteLockResourceCache, 'loadInBackground');

		await Resource.save({ id: resource.id, encryption_blob_encrypted: 1 });
		noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), true);
		expect(loadInBackground).toHaveBeenCalledTimes(0);

		await Resource.save({ id: resource.id, encryption_blob_encrypted: 0 });
		noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), true);
		expect(loadInBackground).toHaveBeenCalledTimes(1);
	});

	it('should decrypt the attachments of a note a few at a time, and only once', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const resources = [1, 2, 3, 4, 5, 6].map(i => ({ ...resource, id: resource.id.slice(0, 31) + i }));
		let running = 0;
		let mostRunning = 0;
		const load = jest.spyOn(NoteLockResourceCache, 'load').mockImplementation(async () => {
			mostRunning = Math.max(mostRunning, ++running);
			await msleep(10);
			running--;
			return '';
		});

		await Promise.all([...resources, ...resources].map(r => NoteLockResourceCache.loadInBackground(r)));

		expect(load).toHaveBeenCalledTimes(6);
		expect(mostRunning).toBe(4);
	});

	it('should not decrypt the attachments still waiting when the note is left', async () => {
		const { resource } = await lockedNoteWithAttachment();
		const load = jest.spyOn(NoteLockResourceCache, 'load').mockResolvedValue('');
		const loading = [1, 2, 3, 4, 5, 6].map(i => NoteLockResourceCache.loadInBackground({ ...resource, id: resource.id.slice(0, 31) + i }));

		NoteLockResourceCache.cancelLoading();
		await Promise.all(loading);

		expect(load.mock.calls.length).toBeLessThanOrEqual(4);
	});

	it('should show that an attachment cannot be decrypted, and only try again when a note is opened again', async () => {
		const { resource } = await lockedNoteWithAttachment();
		await shim.fsDriver().writeFile(Resource.fullPath(resource), 'not encrypted', 'utf8');
		const load = jest.spyOn(NoteLockResourceCache, 'load');
		const infos = async () => noteLockResourceInfos(await attachedResources(`![](:/${resource.id})`), true)[resource.id].noteLock;
		const finished = () => new Promise(resolve => eventManager.once(EventName.NoteLockResourceDecrypted, resolve));

		let ended = finished();
		expect(await infos()).toMatchObject({ failed: false });
		await ended;
		expect(await infos()).toMatchObject({ path: undefined, failed: true });
		expect(load).toHaveBeenCalledTimes(1);

		NoteLockResourceCache.cancelLoading();
		ended = finished();
		expect(await infos()).toMatchObject({ failed: false });
		await ended;
		expect(load).toHaveBeenCalledTimes(2);
	});

	it('should map the decrypted copy of a locked attachment for the Rich Text editor, and back', async () => {
		const { resource } = await lockedNoteWithAttachment();
		await NoteLockResourceCache.load(resource);
		const body = `![](:/${resource.id})`;

		const html = await Note.replaceResourceInternalToExternalLinks(body, { useAbsolutePaths: true });
		expect(html).toContain(NoteLockResourceCache.relativePath(resource));

		expect(await Note.replaceResourceExternalToInternalLinks(html, { useAbsolutePaths: true })).toBe(body);
	});
});
