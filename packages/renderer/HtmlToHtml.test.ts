import HtmlToHtml, { splitHtml, SplittedHtml } from './HtmlToHtml';
import defaultResourceModel from './defaultResourceModel';
import { RendererTheme } from './types';

describe('HtmlToHtml', () => {

	test('should split an HTML string into HTML and CSS', () => {
		const testCases: [string, SplittedHtml][] = [
			[
				'',
				{
					html: '',
					css: '',
				},
			],
			[
				'<style>b { font-weight: bold; }</style>\n<div>hello</div>\n<p>another line</p>',
				{
					html: '\n<div>hello</div>\n<p>another line</p>',
					css: 'b { font-weight: bold; }',
				},
			],
			[
				'<STYLE>b { font-weight: bold; }</STYLE>\n<div>hello</div>',
				{
					html: '\n<div>hello</div>',
					css: 'b { font-weight: bold; }',
				},
			],
			[
				'<html><head><STYLE>b { font-weight: bold; }</STYLE></head>\n<div>hello</div>',
				{
					html: '<html><head><STYLE>b { font-weight: bold; }</STYLE></head>\n<div>hello</div>',
					css: '',
				},
			],
			// cSpell:disable
			[
				`<style></style>
<p><br></p><div class="moz-forward-container"><br><br>-------- Message transféré --------<table class="moz-email-headers-table" cellspacing="0" cellpadding="0" border="0"><tbody><tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">Sujet&nbsp;:</th><td>
Your car rental booking DC-7706328 is confirmed (pick-up on 1 October 2024)</td></tr></tbody></table><style type="text/css"></style>`,
				{
					html: `
<p><br></p><div class="moz-forward-container"><br><br>-------- Message transféré --------<table class="moz-email-headers-table" cellspacing="0" cellpadding="0" border="0"><tbody><tr><th valign="BASELINE" nowrap="nowrap" align="RIGHT">Sujet&nbsp;:</th><td>
Your car rental booking DC-7706328 is confirmed (pick-up on 1 October 2024)</td></tr></tbody></table><style type="text/css"></style>`,
					css: '',
				},
			],
			// cSpell:enable
		];

		for (const t of testCases) {
			const [input, expected] = t;
			const actual = splitHtml(input);
			expect(actual).toEqual(expected);
		}
	});

	test('should show a padlock to tap next to an image whose lock does not match its note', async () => {
		const resourceId = 'f6afba55bdf74568ac94f8d1e3578d2c';
		const ResourceModel = {
			...defaultResourceModel,
			isResourceUrl: (url: string) => url.startsWith(':/'),
			urlToId: (url: string) => url.substring(2),
			filename: (resource: { id?: string }) => `${resource.id}.png`,
			isSupportedImageMimeType: (type: string) => type === 'image/png',
		};
		const render = async (mismatch: boolean) => (await new HtmlToHtml({ ResourceModel }).render(`<img width="10" src=":/${resourceId}" alt="a">`, {} as RendererTheme, {
			bodyOnly: true,
			resources: {
				[resourceId]: { item: { id: resourceId, mime: 'image/png', updated_time: 1 }, localState: { fetch_status: 2 }, noteLock: { mismatch } },
			},
		})).html;

		const image = `<img width="10" data-resource-id="${resourceId}" src="./${resourceId}.png?t=1" alt="a"/>`;
		expect(await render(false)).toBe(image);
		const boxed = await render(true);
		expect(boxed.startsWith(`<span class="note-lock-mismatch-group">${image}<span class="note-lock-indicator"`)).toBe(true);
		expect(boxed).toContain(`noteLockToggle:${resourceId}`);
	});

});
