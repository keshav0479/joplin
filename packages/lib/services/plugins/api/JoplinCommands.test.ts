import CommandService from '../../CommandService';
import Plugin from '../Plugin';
import JoplinCommands from './JoplinCommands';

describe('JoplinCommands', () => {

	it.each([
		{ enabledCondition: 'markdownEditorPaneVisible && !noteIsReadOnly', locked: false },
		{ enabledCondition: '!noteIsReadOnly || modalDialogVisible', locked: false },
		{ enabledCondition: 'oneNoteSelected', locked: true },
		{ enabledCondition: undefined, locked: true },
	])('should disable the plugin commands that need an editable note in a locked note: $enabledCondition', async ({ enabledCondition, locked }) => {
		const plugin = { addOnUnloadListener: jest.fn() } as unknown as Plugin;
		await new JoplinCommands(plugin).register({ name: 'testPluginCommand', label: 'Test', enabledCondition, execute: async () => {} });

		const context = { markdownEditorPaneVisible: true, oneNoteSelected: true, noteIsReadOnly: false, modalDialogVisible: false };
		expect(CommandService.instance().isEnabled('testPluginCommand', { ...context, noteIsLocked: false })).toBe(true);
		expect(CommandService.instance().isEnabled('testPluginCommand', { ...context, noteIsLocked: true })).toBe(locked);
	});
});
