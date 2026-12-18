import InteropService_Exporter_Base from './InteropService_Exporter_Base';
import BaseItem from '../../models/BaseItem';
import BaseModel from '../../BaseModel';
import { basename } from '../../path-utils';
import shim from '../../shim';
import { BaseItemEntity, NoteEntity, ResourceEntity } from '../database/types';
import EncryptionService from '../e2ee/EncryptionService';
import NoteLockNote from '../noteLock/NoteLockNote';
import NoteLockResource from '../noteLock/NoteLockResource';
import NoteLockKey, { noteLockKeyFileName, syncedNoteLockKeyFileName } from '../noteLock/NoteLockKey';
import { noteLockKeyConflict } from '../synchronizer/syncInfoUtils';

export default class InteropService_Exporter_Raw extends InteropService_Exporter_Base {

	private destDir_: string;
	private resourceDir_: string;
	private hasLockedItems_ = false;
	// Items already moved to the synced key during a migration are no longer on the profile key.
	private hasAnyLockedItems_ = false;

	public async init(destDir: string) {
		this.destDir_ = destDir;
		this.resourceDir_ = destDir ? `${destDir}/resources` : null;

		await shim.fsDriver().mkdir(this.destDir_);
		await shim.fsDriver().mkdir(this.resourceDir_);
	}

	// Not behind the feature flag: importers that predate note lock ignore the key file. Only the profile's key can be exported,
	// so notes and attachments locked with another key do not bring it in.
	private async isLockedWithProfileKey_(readHeader: ()=> Promise<Record<string, string | number>>) {
		const keyId = NoteLockKey.instance().load()?.id;
		if (!keyId) return false;
		try {
			return (await readHeader()).masterKeyId === keyId;
		} catch {
			return false;
		}
	}

	public async processItem(itemType: number, item: BaseItemEntity) {
		if (itemType === BaseModel.TYPE_NOTE) {
			const note = item as NoteEntity;
			if (note.is_locked) this.hasAnyLockedItems_ = true;
			if (!this.hasLockedItems_ && NoteLockNote.isLocked(note)) this.hasLockedItems_ = await this.isLockedWithProfileKey_(() => EncryptionService.instance().decodeHeaderString(note.body, true));
		}
		const ItemClass = BaseItem.getClassByItemType(itemType);
		const serialized = await ItemClass.serialize(item);
		const filePath = `${this.destDir_}/${ItemClass.systemPath(item)}`;
		await shim.fsDriver().writeFile(filePath, serialized, 'utf-8');
	}

	public async processResource(resource: ResourceEntity, filePath: string) {
		// A locked attachment can be in a note that is not locked.
		if (resource.is_locked) {
			this.hasAnyLockedItems_ = true;
			if (!this.hasLockedItems_) this.hasLockedItems_ = await this.isLockedWithProfileKey_(() => NoteLockResource.fileHeader(resource));
		}
		const destResourcePath = `${this.resourceDir_}/${basename(filePath)}`;
		await shim.fsDriver().copy(filePath, destResourcePath);
	}

	public async close() {
		// The key travels with the backup, so a backup plus the password is always enough to recover.
		if (this.hasLockedItems_) {
			const key = NoteLockKey.instance().load();
			if (key) await shim.fsDriver().writeFile(`${this.destDir_}/${noteLockKeyFileName}`, JSON.stringify(key), 'utf-8');
		}
		// The profile only parks the synced key until the migration finishes, so a backup made meanwhile keeps it too.
		const conflict = noteLockKeyConflict();
		if (conflict && this.hasAnyLockedItems_) await shim.fsDriver().writeFile(`${this.destDir_}/${syncedNoteLockKeyFileName}`, JSON.stringify(conflict.noteLockKey), 'utf-8');
	}
}
