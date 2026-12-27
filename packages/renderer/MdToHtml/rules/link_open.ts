import { Link, LinkRenderingType, RuleOptions } from '../../MdToHtml';
import linkReplacement from '../linkReplacement';
import renderMedia, { Options as RenderMediaOptions } from '../renderMedia';
import * as utils from '../../utils';
import type * as MarkdownIt from 'markdown-it';
import type Token = require('markdown-it/lib/token');

const urlUtils = require('../../urlUtils.js');

function plugin(markdownIt: MarkdownIt, ruleOptions: RuleOptions) {
	markdownIt.renderer.rules.link_open = function(tokens: Token[], idx: number) {
		const token = tokens[idx];
		const href = utils.getAttr(token.attrs, 'href');
		const resourceHrefInfo = urlUtils.parseResourceUrl(href);
		const isResourceUrl = ruleOptions.resources && !!resourceHrefInfo;
		const title = utils.getAttr(token.attrs, 'title', isResourceUrl ? '' : href);

		const replacement = linkReplacement(href, {
			title,
			resources: ruleOptions.resources,
			resourcesPending: ruleOptions.resourcesPending,
			ResourceModel: ruleOptions.ResourceModel,
			linkRenderingType: ruleOptions.linkRenderingType,
			plainResourceRendering: ruleOptions.plainResourceRendering,
			postMessageSyntax: ruleOptions.postMessageSyntax,
			enableLongPress: ruleOptions.enableLongPress,
			itemIdToUrl: ruleOptions.itemIdToUrl,
			showNoteLinkIcon: ruleOptions.showNoteLinkIcon,
		});

		const link: Link = {
			href: href,
			resource: replacement.resource,
			resourceReady: replacement.resourceReady,
			resourceFullPath: replacement.resourceFullPath,
		};
		// An attachment shown with a preview below its link, such as a PDF, gets one box around both, like an embedded image.
		link.noteLockBox = !!replacement.resource?.id && !!ruleOptions.resources?.[replacement.resource.id]?.noteLock?.mismatch
			&& ruleOptions.linkRenderingType !== LinkRenderingType.HrefHandler && !ruleOptions.plainResourceRendering
			&& !!renderMedia(link, ruleOptions as RenderMediaOptions, {});
		ruleOptions.context.currentLinks.push(link);

		return link.noteLockBox ? `<span class="note-lock-mismatch-group -media">${replacement.html}` : replacement.html;
	};
}

export default { plugin };
