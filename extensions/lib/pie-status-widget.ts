import { fileURLToPath } from 'node:url';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import {
	type Component,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	matchesKey,
	sliceByColumn,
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

type Category = 'ext' | 'skill' | 'mcp';
type ChipRange = { start: number; end: number; key: string };

function baseName(path: string): string {
	const parts = path.split(/[\\/]/);
	return parts[parts.length - 1] || path;
}

export class PieStatusWidget implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly ctx: ExtensionContext;
	private readonly getState: () => PieStatusState;
	private readonly getCounts: () => LoadedCounts;
	private readonly onToggleRawLog: () => void | Promise<void>;
	private ranges: ChipRange[] = [];
	private expanded: Category | undefined;
	private scrollOffset = 0;
	private maxScroll = 0;

	constructor(
		tui: TUI,
		theme: Theme,
		ctx: ExtensionContext,
		getState: () => PieStatusState,
		getCounts: () => LoadedCounts,
		onToggleRawLog: () => void | Promise<void>
	) {
		this.tui = tui;
		this.theme = theme;
		this.ctx = ctx;
		this.getState = getState;
		this.getCounts = getCounts;
		this.onToggleRawLog = onToggleRawLog;
	}

	private namesFor(key: Category, counts: LoadedCounts): string[] {
		if (key === 'ext') return counts.extensionPaths.map(baseName);
		if (key === 'skill') return counts.skillNames;
		return counts.mcpNames;
	}

	private backgroundFor(key: Category): 'toolErrorBg' | 'searchMatchBg' | 'toolSuccessBg' {
		if (key === 'ext') return 'toolErrorBg';
		if (key === 'skill') return 'searchMatchBg';
		return 'toolSuccessBg';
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

		const innerWidth = Math.max(1, width - 2);
		const piePlain = ' pie ';
		const rawPlain = `raw-log ${rawStatus} `;
		const basePlain: Record<Category, string> = {
			ext: `ext ${counts.extensions} `,
			skill: `skill ${counts.skills} `,
			mcp: `mcp ${counts.mcp} `
		};

		const pieStyled = this.theme.bg('selectedBg', this.theme.fg('accent', piePlain));
		const rawStyled = this.theme.bg('selectedBg', this.theme.fg(rawColor, rawPlain));

		let plain = '';
		let styled = '';
		this.ranges = [];
		this.maxScroll = 0;

		const add = (key: string, plainText: string, styledText: string) => {
			const start = visibleWidth(plain);
			plain += plainText;
			styled += styledText;
			this.ranges.push({ start, end: visibleWidth(plain), key });
		};

		add('pie', piePlain, pieStyled);
		add('rawlog', rawPlain, rawStyled);

		const order: Category[] = ['ext', 'skill', 'mcp'];
		for (const key of order) {
			const label = basePlain[key];
			if (key !== this.expanded) {
				const background = this.backgroundFor(key);
				add(key, label, this.theme.bg(background, this.theme.fg('text', label)));
				continue;
			}

			const names = this.namesFor(key, counts);
			const namesText = names.length > 0 ? names.join(' │ ') : '(none)';
			const otherWidth =
				visibleWidth(piePlain) +
				visibleWidth(rawPlain) +
				order
					.filter((other) => other !== key)
					.reduce((sum, other) => sum + visibleWidth(basePlain[other]), 0);
			const availableNames = Math.max(4, innerWidth - otherWidth - visibleWidth(label) - 5);
			const maxScroll = Math.max(0, visibleWidth(namesText) - availableNames);
			this.maxScroll = maxScroll;
			this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScroll));

			const offset = this.scrollOffset;
			const window = sliceByColumn(namesText, offset, availableNames);
			const hasLeft = offset > 0;
			const hasRight = offset < maxScroll;
			const background = this.backgroundFor(key);
			const style = (text: string) => this.theme.bg(background, this.theme.fg('text', text));

			add(key, label, style(label));
			if (hasLeft) add(`${key}-left`, '‹ ', style('‹ '));
			add(`${key}-names`, `${window} `, style(`${window} `));
			if (hasRight) add(`${key}-right`, '› ', style('› '));
		}

		const line = truncateToWidth(styled, innerWidth);
		return ['', truncateToWidth(` ${line} `, width), ''];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.y !== 1) return undefined;
		const x = event.x - 1;
		if (x < 0) return undefined;

		if (event.type === 'wheel') {
			if (!this.expanded || this.maxScroll === 0) return undefined;
			const hit = this.ranges.find(
				(range) =>
					x >= range.start &&
					x < range.end &&
					(range.key === this.expanded || range.key.startsWith(`${this.expanded}-`))
			);
			if (!hit) return undefined;
			const delta = (event.wheelDelta ?? 0) < 0 ? -1 : 1;
			this.scrollOffset = Math.max(0, Math.min(this.maxScroll, this.scrollOffset + delta));
			this.tui.requestRender();
			return { handled: true };
		}

		if (event.type !== 'click' || event.button !== 'left') return undefined;
		const hit = this.ranges.find((range) => x >= range.start && x < range.end);
		if (!hit) return undefined;

		if (hit.key === 'pie') {
			void this.openPieDetails();
			return { handled: true };
		}
		if (hit.key === 'rawlog') {
			void this.onToggleRawLog();
			return { handled: true };
		}
		if (hit.key === 'ext' || hit.key === 'skill' || hit.key === 'mcp') {
			this.expanded = this.expanded === hit.key ? undefined : hit.key;
			this.scrollOffset = 0;
			this.tui.requestRender();
			return { handled: true };
		}
		if (hit.key.endsWith('-left') || hit.key.endsWith('-right')) {
			const delta = hit.key.endsWith('-left') ? -1 : 1;
			this.scrollOffset = Math.max(0, Math.min(this.maxScroll, this.scrollOffset + delta));
			this.tui.requestRender();
			return { handled: true };
		}

		return undefined;
	}

	invalidate(): void {
		this.ranges = [];
	}

	private async openPieDetails() {
		const counts = this.getCounts();
		const list = (items: string[], max = 20) => {
			const lines = items.slice(0, max).map((item) => `  ${item}`);
			if (items.length > max) lines.push(`  … ${items.length - max} more`);
			return lines.length > 0 ? lines : ['  (none)'];
		};
		const lines = [
			'package: @megorich/pie',
			`extensions: ${counts.extensions}`,
			`skills: ${counts.skills}`,
			`mcp: ${counts.mcp}`,
			'',
			'extension paths:',
			...list(counts.extensionPaths)
		];

		await this.ctx.ui.custom<void>(
			(_tui, theme, _keybindings, done) =>
				new DetailsOverlay(theme, 'pie', lines, () => done(undefined)),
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
