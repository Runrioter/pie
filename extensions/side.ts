import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { openSideChat } from './lib/side-chat.ts';
import { closeActiveSideChat } from './lib/side-tabs.ts';

export default function (pi: ExtensionAPI) {
	pi.registerCommand('side', {
		description: 'Open a temporary side conversation (read-only files)',
		handler: async (args, ctx) => {
			await openSideChat(ctx, args.trim() || undefined);
		}
	});
	pi.on('session_shutdown', () => {
		closeActiveSideChat();
	});
}
