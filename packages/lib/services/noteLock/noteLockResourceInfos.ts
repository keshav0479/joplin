import Resource from '../../models/Resource';
import type { AttachedResources } from '../../utils/attachedResources';
import isNoteLockEnabled from './isNoteLockEnabled';
import NoteLockResourceCache from './NoteLockResourceCache';
import NoteLockSession from './NoteLockSession';

// Adds what the viewers need for the attachments of a note under note lock: the decrypted copy of a locked
// attachment once it is ready or that it cannot be decrypted, whether the session is locked, and whether its lock
// differs from the note's. Locked attachments with no copy yet start decrypting in the background, and a
// NoteLockResourceDecrypted event follows each one, so the note is shown again with it.
const noteLockResourceInfos = (resources: AttachedResources, noteIsLocked: boolean): AttachedResources => {
	if (!isNoteLockEnabled()) return resources;
	const sessionLocked = !NoteLockSession.instance().isUnlocked();
	const output: AttachedResources = {};
	for (const [id, info] of Object.entries(resources)) {
		const isLocked = !!info.item.is_locked;
		const mismatch = isLocked !== noteIsLocked;
		if (!isLocked && !mismatch) {
			output[id] = info;
			continue;
		}
		const path = isLocked && !sessionLocked ? NoteLockResourceCache.relativePath(info.item) : undefined;
		const failed = isLocked && NoteLockResourceCache.hasFailed(info.item);
		output[id] = { ...info, noteLock: { path, sessionLocked, failed, mismatch } };
		const isReady = info.localState.fetch_status === Resource.FETCH_STATUS_DONE && !info.item.encryption_blob_encrypted;
		if (isLocked && !path && !failed && !sessionLocked && isReady) {
			void NoteLockResourceCache.loadInBackground(info.item);
		}
	}
	return output;
};

export default noteLockResourceInfos;
