import { _ } from '../../locale';
import Resource from '../../models/Resource';
import shim, { MessageBoxType } from '../../shim';
import { throwIfMigrationNeeded } from './bulkSetNoteLockState';
import isNoteLockEnabled from './isNoteLockEnabled';
import NoteLockResource from './NoteLockResource';
import NoteLockSession from './NoteLockSession';
import { NoteLockPrompts, unlockNoteLockSession } from './noteLockPrompts';

// For the padlock shown next to an attachment whose lock does not match its note's: offers to make the attachment match,
// which changes it in every note that uses it.
const toggleAttachmentLock = async (resourceId: string, prompts: NoteLockPrompts) => {
	if (!isNoteLockEnabled()) return;
	try {
		const resource = await Resource.load(resourceId, { fields: ['id', 'is_locked'] });
		if (!resource) return;
		const removeLock = !!resource.is_locked;
		// Remove lock chosen while the session is locked already answers the question below.
		let confirmed = false;
		if (removeLock && !NoteLockSession.instance().isUnlocked()) {
			const answer = await shim.showMessageBox(_('This attachment is locked, but its note is not. Would you like to unlock the session to show it, or remove the lock from the attachment?'), {
				buttons: [_('Unlock'), _('Remove lock'), _('Cancel')],
				cancelId: 2,
			});
			if (answer === 0) {
				await unlockNoteLockSession(prompts);
				return;
			}
			if (answer !== 1) return;
			confirmed = true;
		}
		if (!confirmed) {
			const question = removeLock
				? _('This attachment is locked, but its note is not. Would you like to remove the lock from it? This removes the lock from the attachment in all notes that use it.')
				: _('This attachment is not locked, but its note is. Would you like to lock it? This locks the attachment in all notes that use it.');
			if (await shim.showMessageBox(question, { buttons: [_('Yes'), _('No')], type: MessageBoxType.Confirm, cancelId: 1 }) !== 0) return;
		}
		throwIfMigrationNeeded();
		if (!await unlockNoteLockSession(prompts)) return;
		await NoteLockResource.setLockState(resourceId, !removeLock);
	} catch (error) {
		await shim.showErrorDialog(error.message);
	}
};

// Shown from the warning next to the title, since the padlocks are only in the viewer.
export const attachmentLockMismatchMessage = (noteIsLocked: boolean) => {
	return noteIsLocked
		? _('This note is locked, but not all attachments are locked. To view or lock the attachments which are not locked, please switch the editor to view mode')
		: _('This note is not locked, but some attachments are locked. To view or unlock the attachments which are locked, please switch the editor to view mode');
};

// A revision cannot be changed, so there the padlock only unlocks the session, to show a locked attachment.
export const unlockForRevisionAttachment = async (resourceId: string, prompts: NoteLockPrompts) => {
	if (!isNoteLockEnabled() || NoteLockSession.instance().isUnlocked()) return;
	try {
		if ((await Resource.load(resourceId, { fields: ['is_locked'] }))?.is_locked) await unlockNoteLockSession(prompts);
	} catch (error) {
		await shim.showErrorDialog(error.message);
	}
};

export default toggleAttachmentLock;
