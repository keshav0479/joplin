import Logger from '@joplin/utils/Logger';
import fastDeepEqual = require('fast-deep-equal');
import eventManager, { EventName, ResourceChangeEvent } from '../eventManager';
import Note from '../models/Note';
import DecryptionWorker from '../services/DecryptionWorker';
import ResourceFetcher from '../services/ResourceFetcher';
import NoteLockResourceCache from '../services/noteLock/NoteLockResourceCache';
import isNoteLockEnabled from '../services/noteLock/isNoteLockEnabled';
import noteLockResourceInfos from '../services/noteLock/noteLockResourceInfos';
import shim from '../shim';
import { AttachedResources, attachedResourcesByIds } from './attachedResources';

const logger = Logger.create('AttachedResourcesLoader');

// Loads the attachments of the note or revision a viewer shows, then follows their changes and those of the text. Each
// note or revision gets its own loader, so nothing is published for one that is not shown anymore.
export default class AttachedResourcesLoader {

	private body_ = '';
	private noteIsLocked_ = false;
	private scannedBody_: string = null;
	private linkedIds_ = new Set<string>();
	private changedIds_ = new Set<string>();
	private resources_: AttachedResources = null;
	private published_: AttachedResources = null;
	private timer_: ReturnType<typeof shim.setTimeout> = null;
	private loading_ = false;
	private destroyed_ = false;

	public constructor(private onChange_: (resources: AttachedResources)=> void) {
		ResourceFetcher.instance().on('downloadComplete', this.onResourceChange_);
		ResourceFetcher.instance().on('downloadStarted', this.onResourceChange_);
		DecryptionWorker.instance().on('resourceDecrypted', this.onResourceChange_);
		eventManager.on(EventName.ResourceChange, this.onResourceChange_);
		eventManager.on(EventName.NoteLockResourceDecrypted, this.onResourceChange_);
		eventManager.on(EventName.NoteLockSessionChange, this.publish_);
	}

	public destroy() {
		this.destroyed_ = true;
		shim.clearTimeout(this.timer_);
		ResourceFetcher.instance().off('downloadComplete', this.onResourceChange_);
		ResourceFetcher.instance().off('downloadStarted', this.onResourceChange_);
		DecryptionWorker.instance().off('resourceDecrypted', this.onResourceChange_);
		eventManager.off(EventName.ResourceChange, this.onResourceChange_);
		eventManager.off(EventName.NoteLockResourceDecrypted, this.onResourceChange_);
		eventManager.off(EventName.NoteLockSessionChange, this.publish_);
		// The attachments stop decrypting. The finished copies stay for when the note is opened again.
		if (isNoteLockEnabled()) NoteLockResourceCache.cancelLoading();
	}

	public update(body: string, noteIsLocked: boolean) {
		this.body_ = body;
		this.noteIsLocked_ = noteIsLocked;
		// The first time, right after the text is on screen. That is not done with requestAnimationFrame, which stops while
		// the main window is minimised, even for a note open in another window.
		this.schedule_(this.resources_ ? 100 : 20);
	}

	private onResourceChange_ = ({ id }: ResourceChangeEvent) => {
		if (this.resources_ && !this.linkedIds_.has(id)) return;
		this.changedIds_.add(id);
		// The viewers render the whole note again each time, so that happens less often in a note with many attachments.
		this.schedule_(Math.min(2000, Math.max(100, this.linkedIds_.size)));
	};

	private schedule_(delay: number) {
		if (this.timer_ || this.loading_ || this.destroyed_) return;
		this.timer_ = shim.setTimeout(() => {
			this.timer_ = null;
			void this.load_();
		}, delay);
	}

	// Only the attachments that are new in the text or that changed are read from the database.
	private async load_() {
		this.loading_ = true;
		const idsToLoad = this.changedIds_;
		this.changedIds_ = new Set();
		let loaded: AttachedResources = {};
		try {
			if (this.scannedBody_ !== this.body_) {
				this.scannedBody_ = this.body_;
				const linkedIds = Note.linkedItemIds(this.body_);
				for (const id of linkedIds) {
					if (!this.linkedIds_.has(id)) idsToLoad.add(id);
				}
				this.linkedIds_ = new Set(linkedIds);
			}
			loaded = await attachedResourcesByIds([...idsToLoad]);
		} catch (error) {
			logger.error('Could not load the attachments:', error);
		}
		this.loading_ = false;
		if (this.destroyed_) return;

		const previous = this.resources_;
		this.resources_ = {};
		for (const id of this.linkedIds_) {
			const resource = loaded[id] ?? previous?.[id];
			if (resource) this.resources_[id] = resource;
		}
		this.publish_();
		// What changed meanwhile.
		if (this.changedIds_.size || this.scannedBody_ !== this.body_) this.schedule_(100);
	}

	private publish_ = () => {
		if (!this.resources_) return;
		const resources = noteLockResourceInfos(this.resources_, this.noteIsLocked_);
		if (fastDeepEqual(resources, this.published_)) return;
		this.published_ = resources;
		this.onChange_(resources);
	};
}
