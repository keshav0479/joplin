import defaultResourceModel from './defaultResourceModel';
import { imageReplacement, noteLockIndicator } from './utils';
import { describe, test, expect } from '@jest/globals';

describe('utils', () => {

	test('should show a locked image as decrypting, as locked with a tap to unlock, or from its decrypted copy', () => {
		const resourceId = 'f6afba55bdf74568ac94f8d1e3578d2c';
		const ResourceModel = {
			...defaultResourceModel,
			isResourceUrl: (url: string) => url.startsWith(':/'),
			urlToId: (url: string) => url.substring(2),
			filename: (resource: { id?: string }) => `${resource.id}.png`,
			isSupportedImageMimeType: (type: string) => type === 'image/png',
		};
		const render = (noteLock: { path?: string; sessionLocked?: boolean; failed?: boolean; mismatch?: boolean }, fetchStatus = 2) => imageReplacement(ResourceModel, { src: `:/${resourceId}`, alt: '', title: '' }, {
			[resourceId]: {
				item: { id: resourceId, is_locked: 1, mime: 'image/png', updated_time: 1 },
				localState: { fetch_status: fetchStatus },
				noteLock,
			},
		}, './', null, 'postMessage');

		expect(render({})).toContain('resource-status-decrypting');
		expect(render({ failed: true })).toContain('resource-status-error');
		expect(render({ failed: true, sessionLocked: true })).toContain('resource-status-locked');
		const locked = render({ sessionLocked: true }) as string;
		expect(locked).toContain('resource-status-locked');
		expect(locked).toContain(`onclick="postMessage(&quot;joplin://${resourceId}&quot;, { resourceId: &quot;${resourceId}&quot; }); return false;"`);
		expect(render({ path: `locked-cache/${resourceId}.png`, mismatch: true })).toEqual({
			'data-resource-id': resourceId,
			src: `./locked-cache/${resourceId}.png?t=1`,
		});
		const lockedMismatch = render({ sessionLocked: true, mismatch: true }) as string;
		expect(lockedMismatch).toContain('resource-status-locked note-lock-mismatch');
		expect(lockedMismatch).toContain(`onclick="event.stopPropagation(); postMessage(&quot;noteLockToggle:${resourceId}&quot;); return false;"`);
		expect(lockedMismatch).not.toContain('note-lock-indicator');
		const downloadError = 3;
		expect(render({ sessionLocked: true, mismatch: true }, downloadError)).toBe(lockedMismatch);
		const grouped = render({ mismatch: true }) as string;
		expect(grouped.startsWith('<span class="note-lock-mismatch-group">')).toBe(true);
		expect(grouped).toContain('class="note-lock-indicator"');
	});

	test('should show a padlock to tap next to an attachment whose lock does not match its note, closed or open like the attachment', () => {
		const resourceId = 'f6afba55bdf74568ac94f8d1e3578d2c';
		const info = (isLocked: number, mismatch: boolean) => ({ item: { id: resourceId, is_locked: isLocked }, localState: { fetch_status: 2 }, noteLock: { mismatch } });

		expect(noteLockIndicator(info(1, false), resourceId, 'postMessage')).toBe('');
		expect(noteLockIndicator(info(1, true), resourceId, null)).toBe('');
		const closed = noteLockIndicator(info(1, true), resourceId, 'postMessage');
		const open = noteLockIndicator(info(0, true), resourceId, 'postMessage');
		expect(closed).toContain(`event.stopPropagation(); postMessage(&quot;noteLockToggle:${resourceId}&quot;); return false;`);
		expect(closed).not.toBe(open);
	});
});
