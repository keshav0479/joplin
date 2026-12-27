import Api, { RequestMethod } from '../Api';
import Note from '../../../models/Note';
import Resource from '../../../models/Resource';
import Setting from '../../../models/Setting';
import shim from '../../../shim';
import { setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../../testing/test-utils';
import JoplinData from '../../plugins/api/JoplinData';

const attachment = async () => {
	await shim.attachFileToNote(await Note.save({ title: 'note' }), `${supportDir}/photo.jpg`);
	return (await Resource.all())[0];
};

const lockedResource = async () => {
	const resource = await attachment();
	// The file itself is not encrypted here, only the lock state matters to these checks.
	await Resource.save({ id: resource.id, is_locked: 1 });
	return resource;
};

describe('routes/resources', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.noteLock', true);
	});

	it('should only give the details of a locked attachment through the API, not its file, its notes or a search result', async () => {
		const resource = await lockedResource();
		const plain = await shim.createResourceFromPath(`${supportDir}/photo.jpg`, { title: 'photo plain' });
		const note = await Note.save({ title: 'both', body: `![](:/${resource.id}) ![](:/${plain.id})` });
		const lockedNote = await Note.save({ title: 'locked', body: `![](:/${plain.id})`, is_locked: 1 });
		const api = new Api();

		expect(await api.route(RequestMethod.GET, `resources/${resource.id}`)).toMatchObject({ id: resource.id, title: resource.title });
		await expect(api.route(RequestMethod.GET, `resources/${resource.id}/file`)).rejects.toMatchObject({ httpCode: 404 });
		const ids = (response: { items: { id: string }[] }) => response.items.map(item => item.id);
		expect(ids(await api.route(RequestMethod.GET, `resources/${resource.id}/notes`))).toEqual([]);
		expect(ids(await api.route(RequestMethod.GET, 'resources')).sort()).toEqual([resource.id, plain.id].sort());
		expect(ids(await api.route(RequestMethod.GET, 'search', { query: 'photo*', type: 'resource' }))).toEqual([plain.id]);
		expect(ids(await api.route(RequestMethod.GET, `notes/${note.id}/resources`))).toEqual([plain.id]);
		// A locked note's body cannot be read, so none of its attachments are listed.
		expect(ids(await api.route(RequestMethod.GET, `notes/${lockedNote.id}/resources`))).toEqual([]);
	});

	it('should let the API delete a locked attachment, but not change it', async () => {
		const resource = await lockedResource();
		const api = new Api();

		await expect(api.route(RequestMethod.PUT, `resources/${resource.id}`, null, null, [{ path: `${supportDir}/photo.jpg` }])).rejects.toMatchObject({ httpCode: 404 });
		await expect(api.route(RequestMethod.PUT, `resources/${resource.id}`, null, JSON.stringify({ title: 'new', is_locked: 0 }))).rejects.toMatchObject({ httpCode: 404 });
		expect(await Resource.load(resource.id)).toMatchObject({ is_locked: 1, title: resource.title });

		await api.route(RequestMethod.DELETE, `resources/${resource.id}`);
		expect(await Resource.load(resource.id)).toBeUndefined();
	});

	it('should not let the API lock an attachment', async () => {
		const resource = await attachment();
		const api = new Api();

		await expect(api.route(RequestMethod.PUT, `resources/${resource.id}`, null, JSON.stringify({ is_locked: 1 }))).rejects.toThrow('The lock state of an attachment cannot be changed through the API');
		expect((await api.route(RequestMethod.GET, `resources/${resource.id}/file`)).body.length).toBeGreaterThan(0);
	});

	it('should not let the file of a locked attachment be replaced, and answer plugins as if it did not exist', async () => {
		const resource = await lockedResource();

		await expect(Resource.updateResourceBlobContent(resource.id, `${supportDir}/photo.jpg`)).rejects.toThrow('Cannot update the file of a locked attachment');
		await expect(new JoplinData(null).resourcePath(resource.id)).rejects.toThrow(`No such resource: ${resource.id}`);
	});
});
