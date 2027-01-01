import eventManager, { EventName } from '../eventManager';
import Note from '../models/Note';
import Resource from '../models/Resource';
import ResourceLocalState from '../models/ResourceLocalState';
import Setting from '../models/Setting';
import { setupDatabaseAndSynchronizer, supportDir, switchClient } from '../testing/test-utils';
import waitFor from '../testing/waitFor';
import shim from '../shim';
import { msleep } from '@joplin/utils/time';
import NoteLockResourceCache from '../services/noteLock/NoteLockResourceCache';
import NoteLockSession from '../services/noteLock/NoteLockSession';
import { AttachedResources } from './attachedResources';
import AttachedResourcesLoader from './AttachedResourcesLoader';

const createResource = () => shim.createResourceFromPath(`${supportDir}/photo.jpg`);

let loader: AttachedResourcesLoader;
let published: AttachedResources[];

const ids = (resources: AttachedResources) => Object.keys(resources).sort();
const latest = () => published[published.length - 1];

const show = async (body: string, noteIsLocked = false) => {
	loader = new AttachedResourcesLoader(resources => published.push(resources));
	loader.update(body, noteIsLocked);
	await waitFor(async () => expect(published).toHaveLength(1));
};

describe('AttachedResourcesLoader', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		published = [];
	});

	afterEach(() => {
		loader.destroy();
		jest.restoreAllMocks();
	});

	it('should load the attachments of a note with one query for each table, and leave out note links and missing ones', async () => {
		const [resource1, resource2] = [await createResource(), await createResource()];
		await Resource.setLocalState(resource2, { fetch_status: Resource.FETCH_STATUS_STARTED });
		const note = await Note.save({ title: 'linked' });
		const selectAll = jest.spyOn(Resource.db(), 'selectAll');

		await show(`![](:/${resource1.id}) [](:/${resource2.id}) [](:/${note.id}) ![](:/${'a'.repeat(32)})`);

		expect(selectAll).toHaveBeenCalledTimes(2);
		expect(ids(latest())).toEqual([resource1.id, resource2.id].sort());
		expect(latest()[resource1.id]).toEqual({ item: await Resource.load(resource1.id), localState: await ResourceLocalState.byResourceId(resource1.id) });
		expect(latest()[resource2.id].localState).toMatchObject({ fetch_status: Resource.FETCH_STATUS_STARTED });
	});

	it('should only load what an edit adds or an event changes, and not look at the text again for an event', async () => {
		const [resource1, resource2] = [await createResource(), await createResource()];
		await show(`![](:/${resource1.id})`);
		const byIds = jest.spyOn(Resource, 'byIds');
		const linkedItemIds = jest.spyOn(Note, 'linkedItemIds');

		loader.update(`![](:/${resource1.id}) ![](:/${resource2.id})`, false);
		await waitFor(async () => expect(published).toHaveLength(2));
		expect(ids(latest())).toEqual([resource1.id, resource2.id].sort());
		expect(byIds).toHaveBeenLastCalledWith([resource2.id]);
		expect(linkedItemIds).toHaveBeenCalledTimes(1);

		await Resource.save({ id: resource1.id, title: 'changed' });
		await waitFor(async () => expect(published).toHaveLength(3));
		expect(latest()[resource1.id].item.title).toBe('changed');
		expect(latest()[resource2.id]).toBe(published[1][resource2.id]);
		expect(byIds).toHaveBeenLastCalledWith([resource1.id]);
		expect(linkedItemIds).toHaveBeenCalledTimes(1);

		loader.update(`![](:/${resource2.id})`, false);
		await waitFor(async () => expect(published).toHaveLength(4));
		expect(ids(latest())).toEqual([resource2.id]);
	});

	it('should end with the latest state of an attachment that changes while the first ones are loading', async () => {
		const resource = await createResource();
		const realByIds = Resource.byIds.bind(Resource);
		jest.spyOn(Resource, 'byIds').mockImplementationOnce(async resourceIds => {
			const old = await realByIds(resourceIds);
			await Resource.save({ id: resource.id, title: 'changed' });
			return old;
		});

		await show(`![](:/${resource.id})`);

		await waitFor(async () => expect(latest()[resource.id].item.title).toBe('changed'));
	});

	it('should not publish anything for a note that is not shown anymore', async () => {
		const resource = await createResource();
		const realByIds = Resource.byIds.bind(Resource);
		const byIds = jest.spyOn(Resource, 'byIds').mockImplementationOnce(async resourceIds => {
			loader.destroy();
			return realByIds(resourceIds);
		});
		loader = new AttachedResourcesLoader(resources => published.push(resources));
		loader.update(`![](:/${resource.id})`, false);

		await waitFor(async () => expect(byIds).toHaveBeenCalled());
		await Resource.save({ id: resource.id, title: 'changed' });
		await msleep(200);

		expect(published).toEqual([]);
	});

	it('should show the note without its attachments when they cannot be loaded', async () => {
		const resource = await createResource();
		jest.spyOn(Resource, 'byIds').mockRejectedValueOnce(new Error('database error'));

		await show(`![](:/${resource.id})`);

		expect(latest()).toEqual({});
	});

	it('should take away the decrypted copy of a locked attachment as soon as the session locks, without loading it again', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		const isUnlocked = jest.spyOn(NoteLockSession.instance(), 'isUnlocked').mockReturnValue(true);
		jest.spyOn(NoteLockResourceCache, 'relativePath').mockReturnValue('copy.jpg');
		const resource = await createResource();
		await Resource.save({ id: resource.id, is_locked: 1 });
		await show(`![](:/${resource.id})`, true);
		expect(latest()[resource.id].noteLock.path).toBe('copy.jpg');
		const byIds = jest.spyOn(Resource, 'byIds');

		isUnlocked.mockReturnValue(false);
		eventManager.emit(EventName.NoteLockSessionChange, { unlocked: false });

		expect(latest()[resource.id].noteLock).toMatchObject({ path: undefined, sessionLocked: true });
		expect(byIds).not.toHaveBeenCalled();
	});
});
