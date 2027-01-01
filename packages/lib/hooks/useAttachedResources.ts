import shim from '../shim';
import { AttachedResources } from '../utils/attachedResources';
import AttachedResourcesLoader from '../utils/AttachedResourcesLoader';
const { useEffect, useRef, useState } = shim.react();

const noResources: AttachedResources = {};

// The attachments of the note or revision that the key stands for. They are pending at first, so that its text is shown
// without waiting for them.
export default (key: unknown, body: string, noteIsLocked: boolean) => {
	const [loaded, setLoaded] = useState<{ key: unknown; resources: AttachedResources }>(null);
	const loaderRef = useRef<AttachedResourcesLoader>(null);

	useEffect(() => {
		const loader = new AttachedResourcesLoader(resources => setLoaded({ key, resources }));
		loaderRef.current = loader;
		return () => loader.destroy();
	}, [key]);

	useEffect(() => {
		loaderRef.current.update(body, noteIsLocked);
	}, [key, body, noteIsLocked]);

	const isLoaded = !!loaded && loaded.key === key;
	return { resources: isLoaded ? loaded.resources : noResources, pending: !!body && !isLoaded };
};
