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
import { getSideTabState } from './side-tabs.ts';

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
		const contentWidth = Math.max(1, width);
		const piePlain = '🥧 pie ';
		const rawPlain = state.broken ? ' raw-log ⚠ ' : state.enabled ? ' raw-log ✔ ' : ' raw-log ✘ ';
		const rawBackground = state.enabled && !state.broken ? 'toolSuccessBg' : 'toolErrorBg';
		const basePlain: Record<Category, string> = {
			ext: ` ext: ${counts.extensions} `,
			skill: ` skill: ${counts.skills} `,
			mcp: ` mcp: ${counts.mcp}`
		};

		const statusBg = 'toolPendingBg';
		const pieStyled = this.theme.bold(this.theme.fg('accent', piePlain));
		const rawStyled = this.theme.bg(rawBackground, this.theme.fg('text', rawPlain));

		this.ranges = [];
		this.maxScroll = 0;

		// Left group: optional main/side tabs, then pie + raw-log.
		const tabState = getSideTabState();
		let tabPlain = '';
		let tabStyled = '';
		const tabRanges: ChipRange[] = [];
		if (tabState.open) {
			const tabs: Array<{ key: 'main' | 'side'; label: string }> = [
				{ key: 'main', label: ' main ' },
				{ key: 'side', label: tabState.streaming ? ' side ● ' : ' side ' }
			];
			for (const tab of tabs) {
				const start = visibleWidth(tabPlain);
				tabPlain += tab.label;
				const active = tabState.active === tab.key;
				const background = active ? 'selectedBg' : 'toolPendingBg';
				const foreground = active ? 'text' : 'muted';
				tabStyled += this.theme.bg(background, this.theme.fg(foreground, tab.label));
				tabRanges.push({ start, end: visibleWidth(tabPlain), key: `tab-${tab.key}` });
			}
		}
		const tabWidth = visibleWidth(tabPlain);
		const leftPlain = tabPlain + piePlain + rawPlain;
		const leftStyled = tabStyled + pieStyled + rawStyled;
		const leftWidth = visibleWidth(leftPlain);
		const leftRanges: ChipRange[] = [
			...tabRanges,
			{ start: tabWidth, end: tabWidth + visibleWidth(piePlain), key: 'pie' },
			{ start: tabWidth + visibleWidth(piePlain), end: leftWidth, key: 'rawlog' }
		];

		// Right group: ext + skill + mcp, anchored to the right edge.
		let rightPlain = '';
		let rightStyled = '';
		const rightRanges: ChipRange[] = [];
		const addRight = (key: string, plainText: string, styledText: string) => {
			const start = visibleWidth(rightPlain);
			rightPlain += plainText;
			rightStyled += styledText;
			rightRanges.push({ start, end: visibleWidth(rightPlain), key });
		};

		const order: Category[] = ['ext', 'skill', 'mcp'];
		for (const key of order) {
			const label = key === this.expanded && key === 'mcp' ? `${basePlain[key]} ` : basePlain[key];
			if (key !== this.expanded) {
				const background = this.backgroundFor(key);
				addRight(key, label, this.theme.bg(background, this.theme.fg('text', label)));
				continue;
			}

			const names = this.namesFor(key, counts);
			const namesText = names.join(', ');
			const otherRightWidth = order
				.filter((other) => other !== key)
				.reduce((sum, other) => sum + visibleWidth(basePlain[other]), 0);
			const availableNames = Math.max(
				4,
				contentWidth - leftWidth - otherRightWidth - visibleWidth(label) - 9
			);
			const maxScroll = Math.max(0, visibleWidth(namesText) - availableNames);
			this.maxScroll = maxScroll;
			this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScroll));

			const offset = this.scrollOffset;
			const window = sliceByColumn(namesText, offset, availableNames);
			const namesContent = window.length > 0 ? `(${window})` : '(none)';
			const hasLeft = offset > 0;
			const hasRight = offset < maxScroll;
			const background = this.backgroundFor(key);
			const style = (text: string) => this.theme.bg(background, this.theme.fg('text', text));

			addRight(key, label, style(label));
			if (hasLeft) addRight(`${key}-left`, '‹ ', style('‹ '));
			const namesTrailing = key === 'mcp' && !hasRight ? '' : ' ';
			addRight(
				`${key}-names`,
				`${namesContent}${namesTrailing}`,
				style(`${namesContent}${namesTrailing}`)
			);
			if (hasRight) {
				const arrow = key === 'mcp' ? '›' : '› ';
				addRight(`${key}-right`, arrow, style(arrow));
			}
		}

		const rightWidth = visibleWidth(rightPlain);
		const gap = Math.max(0, contentWidth - leftWidth - rightWidth);
		const rightOffset = leftWidth + gap;
		this.ranges = [
			...leftRanges,
			...rightRanges.map((range) => ({
				start: range.start + rightOffset,
				end: range.end + rightOffset,
				key: range.key
			}))
		];

		const gapStyled = gap > 0 ? this.theme.bg(statusBg, ' '.repeat(gap)) : '';
		return [truncateToWidth(leftStyled + gapStyled + rightStyled, contentWidth)];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.y !== 0) return undefined;
		const x = event.x;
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

		if (hit.key === 'tab-main' || hit.key === 'tab-side') {
			getSideTabState().switchTab?.(hit.key === 'tab-main' ? 'main' : 'side');
			return { handled: true };
		}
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
		if (hit.key.endsWith('-names')) {
			this.expanded = undefined;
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
