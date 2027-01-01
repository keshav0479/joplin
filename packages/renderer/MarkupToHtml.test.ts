import defaultResourceModel from './defaultResourceModel';
import MarkupToHtml from './MarkupToHtml';
import { MarkupLanguage } from './types';
import { describe, test, expect } from '@jest/globals';

const imageId = 'f6afba55bdf74568ac94f8d1e3578d2c';
const noteId = 'e6afba55bdf74568ac94f8d1e3578d2c';

const ResourceModel = {
	...defaultResourceModel,
	isResourceUrl: (url: string) => url.startsWith(':/'),
	urlToId: (url: string) => url.substring(2),
	filename: (resource: { id?: string }) => `${resource.id}.png`,
	isSupportedImageMimeType: (type: string) => type === 'image/png',
};

describe('MarkupToHtml', () => {

	test.each([
		['Markdown', MarkupLanguage.Markdown, `![](:/${imageId}) [link](:/${noteId})`],
		['Markdown with HTML', MarkupLanguage.Markdown, `<img src=":/${imageId}"/> [link](:/${noteId})`],
		['HTML', MarkupLanguage.Html, `<p><img src=":/${imageId}"/> <a href=":/${noteId}">link</a></p>`],
	])('should show placeholders that cannot be clicked while the resources of a %s note are pending', async (_case, language, markup) => {
		const markupToHtml = new MarkupToHtml({ ResourceModel });
		const render = async (options: object) => (await markupToHtml.render(language, markup, { appearance: 'light' } as never, { bodyOnly: true, ...options })).html;

		const pending = await render({ resources: {}, resourcesPending: true });
		expect(pending.match(/not-loaded-(image-)?resource resource-status-pending/g)).toHaveLength(2);
		expect(pending).not.toContain('onclick');
		expect(pending).toContain('link');

		const loaded = await render({
			resources: { [imageId]: { item: { id: imageId, mime: 'image/png' }, localState: { fetch_status: 2 } } },
			resourcesPending: false,
		});
		expect(loaded).not.toContain('resource-status-');
		expect(loaded).toContain(`${imageId}.png`);
		expect(loaded).toContain(`joplin://${noteId}`);
	});
});
