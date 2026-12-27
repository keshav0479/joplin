import Note from '../models/Note';
import Resource from '../models/Resource';
import ResourceLocalState from '../models/ResourceLocalState';
import { ResourceEntity, ResourceLocalStateEntity } from '../services/database/types';

interface AttachedResource {
	item: ResourceEntity;
	localState: ResourceLocalStateEntity;
	noteLock?: {
		path?: string;
		sessionLocked?: boolean;
		failed?: boolean;
		mismatch?: boolean;
	};
}
export interface AttachedResources {
	[id: string]: AttachedResource;
}

// IDs that are not those of a resource, such as those of note links, are left out.
export const attachedResourcesByIds = async (ids: string[]): Promise<AttachedResources> => {
	const resources: ResourceEntity[] = await Resource.byIds(ids);
	const localStates = await ResourceLocalState.byResourceIds(resources.map(r => r.id));

	const output: AttachedResources = {};
	for (const resource of resources) output[resource.id] = { item: resource, localState: localStates[resource.id] };
	return output;
};

export default async function attachedResources(noteBody: string): Promise<AttachedResources> {
	return attachedResourcesByIds(Note.linkedItemIds(noteBody));
}
