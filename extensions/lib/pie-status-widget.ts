import { fileURLToPath } from 'node:url';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import {
	type Component,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	matchesKey,
	truncateToWidth,
	visibleWidth
} from '@earendil-works/pi-tui';

export const PIE_STATUS_WIDGET_KEY = 'pie-status';

export type PieStatusState = {
	enabled: boolean;
	broken: boolean;
	logFile?: string;
	logDir?: string;
	sessionId: string;
};

export type LoadedCounts = {
	extensions: number;
	skills: number;
	mcp: number;
	extensionPaths: string[];
	skillNames: string[];
	mcpNames: string[];
};

const FILE_LINES_PATH = fileURLToPath(new URL('../file-lines.ts', import.meta.url));

export function collectLoadedCounts(pi: ExtensionAPI): LoadedCounts {
	const commands = pi.getCommands();
	const tools = pi.getAllTools();
	const mcpServers = pi.getMcpServers();
	const extensionPaths = new Set<string>();

	for (const command of commands) {
		if (command.source === 'extension' && !command.sourceInfo.path.startsWith('builtin:')) {
			extensionPaths.add(command.sourceInfo.path);
		}
	}
	for (const tool of tools) {
		if (!tool.sourceInfo.path.startsWith('builtin:')) {
			extensionPaths.add(tool.sourceInfo.path);
		}
	}
	for (const server of mcpServers) {
		extensionPaths.add(server.extensionPath);
	}

	// file-lines registers no command or tool, so it would otherwise be invisible.
	extensionPaths.add(FILE_LINES_PATH);

	const skillNames = [
		...new Set(
			commands
				.filter((command) => command.source === 'skill')
				.map((command) => command.name.replace(/^skill:/, ''))
		)
	].sort();

	const mcpNames = new Set(mcpServers.map((server) => server.name));
	for (const tool of tools) {
		const match = /^mcp__(.+?)__/.exec(tool.name);
		if (match) mcpNames.add(match[1]);
	}

	return {
		extensions: extensionPaths.size,
		skills: skillNames.length,
		mcp: mcpNames.size,
		extensionPaths: [...extensionPaths].sort(),
		skillNames,
		mcpNames: [...mcpNames].sort()
	};
}

class DetailsOverlay implements Component {
	private readonly theme: Theme;
	private readonly title: string;
	private readonly lines: string[];
	private readonly done: () => void;

	constructor(theme: Theme, title: string, lines: string[], done: () => void) {
		this.theme = theme;
		this.title = title;
		this.lines = lines;
		this.done = done;
	}

	render(width: number): string[] {
		const header = truncateToWidth(this.theme.fg('accent', this.title), width);
		const body = this.lines.map((line) => truncateToWidth(line, width));
		const footer = truncateToWidth(this.theme.fg('dim', 'Esc close'), width);
		return [header, ...body, footer];
	}

	handleInput(data: string): void {
		if (matchesKey(data, 'escape') || data === 'q') this.done();
	}

	invalidate(): void {}
}

type ChipKey = 'pie' | 'rawlog' | 'counts';
type ChipRange = { start: number; end: number; key: ChipKey };

export class PieStatusWidget implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly ctx: ExtensionContext;
	private readonly getState: () => PieStatusState;
	private readonly getCounts: () => LoadedCounts;
	private ranges: ChipRange[] = [];

	constructor(
		tui: TUI,
		theme: Theme,
		ctx: ExtensionContext,
		getState: () => PieStatusState,
		getCounts: () => LoadedCounts
	) {
		this.tui = tui;
		this.theme = theme;
		this.ctx = ctx;
		this.getState = getState;
		this.getCounts = getCounts;
	}

	render(width: number): string[] {
		const state = this.getState();
		const counts = this.getCounts();
		const rawStatus = state.broken ? 'ERROR' : state.enabled ? 'ON' : 'OFF';
		const rawColor: 'error' | 'success' | 'dim' = state.broken
			? 'error'
			: state.enabled
				? 'success'
				: 'dim';

		const piePlain = ' pie ';
		const rawPlain = ` raw-log ${rawStatus} `;
		const countsPlain = ` ext ${counts.extensions} · skill ${counts.skills} · mcp ${counts.mcp} `;
		const pieStyled = this.theme.bg('selectedBg', this.theme.fg('accent', piePlain));
		const rawStyled = this.theme.bg('selectedBg', this.theme.fg(rawColor, rawPlain));
		const countsStyled = this.theme.fg('dim', countsPlain);

		let plain = '';
		let styled = '';
		this.ranges = [];

		const add = (key: ChipKey, plainText: string, styledText: string) => {
			if (plain) {
				plain += '  ';
				styled += '  ';
			}
			const start = visibleWidth(plain);
			plain += plainText;
			styled += styledText;
			this.ranges.push({ start, end: visibleWidth(plain), key });
		};

		add('pie', piePlain, pieStyled);
		add('rawlog', rawPlain, rawStyled);

		const gap = width - visibleWidth(plain) - visibleWidth(countsPlain);
		if (gap > 0) {
			plain += ' '.repeat(gap);
			styled += ' '.repeat(gap);
		} else {
			plain += '  ';
			styled += '  ';
		}

		const countsStart = visibleWidth(plain);
		plain += countsPlain;
		styled += countsStyled;
		this.ranges.push({ start: countsStart, end: visibleWidth(plain), key: 'counts' });

		return [truncateToWidth(styled, width)];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== 'click' || event.button !== 'left') return undefined;
		const hit = this.ranges.find((range) => event.x >= range.start && event.x < range.end);
		if (!hit) return undefined;
		void this.openDetails(hit.key);
		return { handled: true };
	}

	invalidate(): void {
		this.ranges = [];
	}

	private async openDetails(key: ChipKey) {
		const state = this.getState();
		const counts = this.getCounts();
		const list = (items: string[], max = 20) => {
			const lines = items.slice(0, max).map((item) => `  ${item}`);
			if (items.length > max) lines.push(`  … ${items.length - max} more`);
			return lines.length > 0 ? lines : ['  (none)'];
		};
		let title: string;
		let lines: string[];

		if (key === 'pie') {
			title = 'pie';
			lines = [
				'package: @megorich/pie',
				`extensions: ${counts.extensions}`,
				`skills: ${counts.skills}`,
				`mcp: ${counts.mcp}`,
				'',
				'extension paths:',
				...list(counts.extensionPaths)
			];
		} else if (key === 'rawlog') {
			title = 'raw-log';
			lines = [
				`status: ${state.broken ? 'ERROR' : state.enabled ? 'ON' : 'OFF'}`,
				`file: ${state.logFile ?? '(none)'}`,
				`dir: ${state.logDir ?? '(none)'}`,
				`session: ${state.sessionId}`
			];
		} else {
			title = 'loaded resources';
			lines = [
				`extensions (${counts.extensions})`,
				...(counts.extensionPaths.length > 0
					? counts.extensionPaths.map((path) => `  ${path}`)
					: ['  (none)']),
				'',
				`skills (${counts.skills})`,
				...(counts.skillNames.length > 0
					? counts.skillNames.map((name) => `  ${name}`)
					: ['  (none)']),
				'',
				`mcp (${counts.mcp})`,
				...(counts.mcpNames.length > 0 ? counts.mcpNames.map((name) => `  ${name}`) : ['  (none)'])
			];
		}

		await this.ctx.ui.custom<void>(
			(_tui, theme, _keybindings, done) =>
				new DetailsOverlay(theme, title, lines, () => done(undefined)),
			{
				overlay: true,
				overlayOptions: {
					anchor: 'right-center',
					width: '60%',
					maxHeight: '70%',
					margin: 1
				}
			}
		);
	}
}
