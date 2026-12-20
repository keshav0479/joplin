import Note from '../../models/Note';
import Resource from '../../models/Resource';
import Setting from '../../models/Setting';
import shim from '../../shim';
import { encryptionService, setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ResourceEntity } from '../database/types';
import EncryptionService from '../e2ee/EncryptionService';
import NoteLockKey from './NoteLockKey';
import NoteLockResource from './NoteLockResource';
import NoteLockService from './NoteLockService';
import NoteLockSession from './NoteLockSession';
import toggleAttachmentLock, { unlockForRevisionAttachment } from './toggleAttachmentLock';

const password = '123456';

const attachment = async (isLocked: boolean) => {
	await shim.attachFileToNote(await Note.save({ title: 'note' }), `${supportDir}/photo.jpg`);
	const resource: ResourceEntity = (await Resource.all())[0];
	if (isLocked) await NoteLockResource.setLockState(resource.id, true);
	return resource;
};

const isLocked = async (resource: ResourceEntity) => !!(await Resource.load(resource.id)).is_locked;

describe('toggleAttachmentLock', () => {

	let promptPassword: jest.Mock;

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		NoteLockKey.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockService.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		Setting.setValue('featureFlag.noteLock', true);
		await NoteLockKey.instance().create(password);
		await NoteLockSession.instance().unlock(password);
		promptPassword = jest.fn().mockResolvedValue(password);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	test.each([
		['remove the lock from a locked attachment', true, 0, false],
		['lock an unlocked attachment', false, 0, true],
		['leave a locked attachment as it is when the answer is No', true, 1, true],
	])('should %s, after asking', async (_case, locked, answer, lockedAfter) => {
		const resource = await attachment(locked);
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValue(answer);

		await toggleAttachmentLock(resource.id, { promptPassword, goToNoteLockSetup: jest.fn() });

		expect(showMessageBox.mock.calls[0][0]).toContain('in all notes that use it');
		expect(await isLocked(resource)).toBe(lockedAfter);
		expect(promptPassword).not.toHaveBeenCalled();
	});

	test.each([
		['only unlock the session when Unlock is chosen', [0], true],
		['remove the lock, going straight to the password, when Remove lock is chosen', [1], false],
		['do nothing when Cancel is chosen', [2], true],
	])('with the session locked, should %s', async (_case, answers, lockedAfter) => {
		const resource = await attachment(true);
		NoteLockSession.instance().lock();
		const showMessageBox = jest.spyOn(shim, 'showMessageBox');
		for (const answer of answers) showMessageBox.mockResolvedValueOnce(answer);

		await toggleAttachmentLock(resource.id, { promptPassword, goToNoteLockSetup: jest.fn() });

		expect(showMessageBox).toHaveBeenCalledTimes(answers.length);
		expect(promptPassword).toHaveBeenCalledTimes(answers[0] === 2 ? 0 : 1);
		expect(await isLocked(resource)).toBe(lockedAfter);
	});

	it('should say an attachment locked before a password reset cannot be unlocked', async () => {
		const resource = await attachment(true);
		NoteLockSession.instance().lock();
		await NoteLockKey.instance().reset('new password');
		await NoteLockSession.instance().unlock('new password');
		jest.spyOn(shim, 'showMessageBox').mockResolvedValue(0);
		const showErrorDialog = jest.spyOn(shim, 'showErrorDialog').mockResolvedValue(undefined);

		await toggleAttachmentLock(resource.id, { promptPassword, goToNoteLockSetup: jest.fn() });

		expect(showErrorDialog).toHaveBeenCalledWith('This attachment could not be unlocked. If it was locked prior to a password reset, the content is no longer recoverable');
		expect(await isLocked(resource)).toBe(true);
	});

	test.each([
		['unlock the session for a locked attachment while the session is locked', true, true, 1],
		['do nothing for an attachment that is not locked', false, true, 0],
		['do nothing while the session is unlocked', true, false, 0],
	])('in a revision, should %s', async (_case, locked, sessionLocked, prompts) => {
		const resource = await attachment(locked);
		if (sessionLocked) NoteLockSession.instance().lock();
		const showMessageBox = jest.spyOn(shim, 'showMessageBox');

		await unlockForRevisionAttachment(resource.id, { promptPassword, goToNoteLockSetup: jest.fn() });

		expect(showMessageBox).not.toHaveBeenCalled();
		expect(promptPassword).toHaveBeenCalledTimes(prompts);
		expect(await isLocked(resource)).toBe(locked);
	});
});
