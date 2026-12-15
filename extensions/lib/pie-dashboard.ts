import { readFileSync } from 'node:fs';
import type {
	ContextUsage,
	ExtensionAPI,
	ExtensionContext,
	Theme
} from '@earendil-works/pi-coding-agent';
import {
	type Component,
	type TUI,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi
} from '@earendil-works/pi-tui';
import {
	buildDashboardMessages,
	buildDashboardResources,
	computeSessionUsage,
	filterDashboardResources,
	formatContextUsage,
	formatCost,
	formatTokenCount,
	type DashboardKind,
	type DashboardResource,
	type DashboardUsage
} from './pie-dashboard-helpers.ts';
import { collectLoadedCounts } from './pie-status-widget.ts';

const OVERLAY_WIDTH = '80%';
const OVERLAY_MAX_HEIGHT = '80%';
const FILTERS: Array<'all' | DashboardKind> = ['all', 'ext', 'skill', 'mcp'];

let dashboardOpen = false;

function kindLabel(kind: DashboardKind): string {
	if (kind === 'ext') return 'ext  ';
	if (kind === 'skill') return 'skill';
	if (kind === 'mcp') return 'mcp  ';
	if (kind === 'user') return 'user ';
	if (kind === 'assistant') return 'asst ';
	return 'tool ';
}

function kindColor(kind: DashboardKind): 'accent' | 'error' | 'warning' | 'success' {
	if (kind === 'ext') return 'error';
	if (kind === 'skill') return 'warning';
	if (kind === 'mcp') return 'success';
	if (kind === 'user') return 'accent';
	if (kind === 'assistant') return 'success';
	return 'warning';
}

export class PieDashboardOverlay implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly resources: DashboardResource[];
	private readonly usage: DashboardUsage;
	private readonly context: ContextUsage | undefined;
	private readonly modelLabel: string;
	private readonly sessionId: string;
	private readonly version: string;
	private readonly done: () => void;
	private query = '';
	private filter: 'all' | DashboardKind = 'all';
	private contentWidth = 80;
	private selected = 0;
	private scrollTop = 0;
	private detail: DashboardResource | undefined;
	private detailScroll = 0;

	constructor(
		tui: TUI,
		theme: Theme,
		resources: DashboardResource[],
		usage: DashboardUsage,
		context: ContextUsage | undefined,
		modelLabel: string,
		sessionId: string,
		version: string,
		done: () => void
	) {
		this.tui = tui;
		this.theme = theme;
		this.resources = resources;
		this.usage = usage;
		this.context = context;
		this.modelLabel = modelLabel;
		this.sessionId = sessionId;
		this.version = version;
		this.done = done;
	}

	private filtered(): DashboardResource[] {
		return filterDashboardResources(this.resources, this.query).filter(
			(resource) => this.filter === 'all' || resource.kind === this.filter
		);
	}

	private viewportHeight(): number {
		return Math.max(3, Math.floor(this.tui.terminal.rows * 0.8) - 14);
	}

	private detailViewportHeight(): number {
		return Math.max(3, Math.floor(this.tui.terminal.rows * 0.8) - 8);
	}

	private ensureSelectionVisible() {
		const count = this.filtered().length;
		if (count === 0) {
			this.selected = 0;
			this.scrollTop = 0;
			return;
		}
		this.selected = Math.max(0, Math.min(this.selected, count - 1));
		const height = this.viewportHeight();
		if (this.selected < this.scrollTop) {
			this.scrollTop = this.selected;
		} else if (this.selected >= this.scrollTop + height) {
			this.scrollTop = this.selected - height + 1;
		}
		this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, count - height)));
	}

	private line(text: string, selected = false): string {
		const width = this.contentWidth;
		const clipped = truncateToWidth(text, width);
		const padded = clipped + ' '.repeat(Math.max(0, width - visibleWidth(clipped)));
		const body = selected ? this.theme.bg('selectedBg', padded) : padded;
		return this.theme.fg('borderAccent', '│ ') + body + this.theme.fg('borderAccent', ' │');
	}

	private borderLine(left: string, right: string, width: number): string {
		return this.theme.fg('borderAccent', left + '─'.repeat(Math.max(0, width - 2)) + right);
	}

	private tokenLines(): string[] {
		const counts = { ext: 0, skill: 0, mcp: 0 };
		for (const resource of this.resources) {
			if (resource.kind === 'ext' || resource.kind === 'skill' || resource.kind === 'mcp') {
				counts[resource.kind] += 1;
			}
		}
		const messageCount =
			this.usage.userMessages + this.usage.assistantMessages + this.usage.toolResults;
		const cacheHit =
			this.usage.cacheHitRate === undefined ? 'n/a' : `${this.usage.cacheHitRate.toFixed(1)}%`;
		return [
			this.line(
				`${this.theme.bold(this.theme.fg('accent', '🥧 pie dashboard'))}  ${this.theme.fg('dim', `v${this.version}`)}  ${this.theme.fg('dim', `ext ${counts.ext} · skill ${counts.skill} · mcp ${counts.mcp} · msg ${messageCount}`)}  ${this.theme.fg('dim', this.sessionId.slice(0, 8))}`
			),
			this.line(
				`${this.theme.fg('dim', 'context')}  ${formatContextUsage(this.context)}  ${this.theme.fg('dim', 'model')}  ${this.modelLabel}`
			),
			this.line(
				`${this.theme.fg('dim', 'tokens ')}  in ${formatTokenCount(this.usage.input)} · out ${formatTokenCount(this.usage.output)} · cache R ${formatTokenCount(this.usage.cacheRead)} W ${formatTokenCount(this.usage.cacheWrite)}`
			),
			this.line(
				`${this.theme.fg('dim', 'total  ')}  ${formatTokenCount(this.usage.total)} · ${formatCost(this.usage.cost)} · cache hit ${cacheHit}`
			),
			this.line(
				`${this.theme.fg('dim', 'messages')}  ${this.usage.userMessages + this.usage.assistantMessages + this.usage.toolResults} · user ${this.usage.userMessages} · assistant ${this.usage.assistantMessages} · tools ${this.usage.toolCalls}`
			),
			this.line(this.theme.fg('border', '─'.repeat(Math.max(1, this.contentWidth))))
		];
	}

	render(width: number): string[] {
		if (width <= 6) return [truncateToWidth('pie dashboard', width)];
		this.contentWidth = Math.max(1, width - 4);
		if (this.detail) return this.renderDetail(width);

		this.ensureSelectionVisible();
		const filtered = this.filtered();
		const lines = this.tokenLines();

		const search = this.query
			? `${this.theme.fg('accent', 'Search: ')}${this.query}${this.theme.fg('accent', '▌')}`
			: `${this.theme.fg('accent', 'Search: ')}${this.theme.fg('dim', 'type to search resources / messages')}${this.theme.fg('accent', '▌')}`;
		lines.push(this.line(search));
		lines.push(
			this.line(
				`${this.theme.fg('dim', 'Filter:')} ${this.filter}  ${this.theme.fg('dim', 'Tab to cycle')}`
			)
		);

		const height = this.viewportHeight();
		if (filtered.length === 0) {
			lines.push(this.line(this.theme.fg('dim', '  (no matches)')));
			for (let index = 1; index < height; index++) {
				lines.push(this.line(''));
			}
		} else {
			for (let index = this.scrollTop; index < this.scrollTop + height; index++) {
				const resource = filtered[index];
				if (!resource) {
					lines.push(this.line(''));
					continue;
				}
				const selected = index === this.selected;
				const marker = selected ? this.theme.fg('accent', '› ') : '  ';
				const tag = this.theme.fg(kindColor(resource.kind), kindLabel(resource.kind));
				const name = this.theme.bold(resource.name);
				const detail = this.theme.fg('dim', resource.detail);
				lines.push(this.line(`${marker}${tag}  ${name}  ${detail}`, selected));
			}
		}

		lines.push(
			this.line(
				this.theme.fg('dim', '↑/↓ move · Enter open · type search · Tab filter · Esc close')
			)
		);
		return [this.borderLine('┌', '┐', width), ...lines, this.borderLine('└', '┘', width)];
	}

	private renderDetail(width: number): string[] {
		const detail = this.detail;
		if (!detail) return [];
		const content = detail.content ?? detail.detail;
		const wrapped = wrapTextWithAnsi(content, this.contentWidth);
		const height = this.detailViewportHeight();
		const maxScroll = Math.max(0, wrapped.length - height);
		this.detailScroll = Math.max(0, Math.min(this.detailScroll, maxScroll));

		const lines = [
			this.line(
				`${this.theme.fg(kindColor(detail.kind), kindLabel(detail.kind))}  ${this.theme.bold(detail.name)}`
			),
			this.line(this.theme.fg('border', '─'.repeat(Math.max(1, this.contentWidth))))
		];
		for (let index = 0; index < height; index++) {
			lines.push(this.line(wrapped[this.detailScroll + index] ?? ''));
		}
		lines.push(this.line(this.theme.fg('dim', 'Esc back · ↑/↓ scroll')));
		return [this.borderLine('┌', '┐', width), ...lines, this.borderLine('└', '┘', width)];
	}

	handleInput(data: string): void {
		if (this.detail) {
			if (matchesKey(data, 'escape')) {
				this.detail = undefined;
				this.detailScroll = 0;
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'up')) {
				this.detailScroll -= 1;
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'down')) {
				this.detailScroll += 1;
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'pageUp')) {
				this.detailScroll -= this.detailViewportHeight();
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'pageDown')) {
				this.detailScroll += this.detailViewportHeight();
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'home')) {
				this.detailScroll = 0;
				this.tui.requestRender();
				return;
			}
			if (matchesKey(data, 'end')) {
				this.detailScroll = Number.MAX_SAFE_INTEGER;
				this.tui.requestRender();
				return;
			}
			return;
		}

		if (matchesKey(data, 'escape')) {
			this.done();
			return;
		}
		if (matchesKey(data, 'return')) {
			const selected = this.filtered()[this.selected];
			if (selected) {
				this.detail = selected;
				this.detailScroll = 0;
				this.tui.requestRender();
			}
			return;
		}
		if (matchesKey(data, 'tab')) {
			const index = FILTERS.indexOf(this.filter);
			this.filter = FILTERS[(index + 1) % FILTERS.length];
			this.selected = 0;
			this.scrollTop = 0;
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'up')) {
			this.selected -= 1;
			this.ensureSelectionVisible();
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'down')) {
			this.selected += 1;
			this.ensureSelectionVisible();
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'pageUp')) {
			this.selected -= this.viewportHeight();
			this.ensureSelectionVisible();
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'pageDown')) {
			this.selected += this.viewportHeight();
			this.ensureSelectionVisible();
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'home')) {
			this.selected = 0;
			this.scrollTop = 0;
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'end')) {
			this.selected = Math.max(0, this.filtered().length - 1);
			this.ensureSelectionVisible();
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'backspace')) {
			this.query = [...this.query].slice(0, -1).join('');
			this.selected = 0;
			this.scrollTop = 0;
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, 'ctrl+u')) {
			this.query = '';
			this.selected = 0;
			this.scrollTop = 0;
			this.tui.requestRender();
			return;
		}
		if (data.length > 0 && !data.startsWith('\x1b') && !/[\x00-\x1f\x7f]/.test(data)) {
			this.query += data;
			this.selected = 0;
			this.scrollTop = 0;
			this.tui.requestRender();
		}
	}

	invalidate(): void {}
}

function readPieVersion(): string {
	try {
		const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
		const parsed = JSON.parse(raw) as { version?: unknown };
		return typeof parsed.version === 'string' ? parsed.version : 'unknown';
	} catch {
		return 'unknown';
	}
}

export async function openPieDashboard(ctx: ExtensionContext, pi: ExtensionAPI) {
	if (ctx.mode !== 'tui') {
		ctx.ui.notify('Pie dashboard requires interactive mode', 'error');
		return;
	}
	if (dashboardOpen) return;
	dashboardOpen = true;

	try {
		const counts = collectLoadedCounts(pi);
		const entries = ctx.sessionManager.getEntries();
		const resources = [...buildDashboardResources(counts), ...buildDashboardMessages(entries)];
		const usage = computeSessionUsage(entries);
		const context = ctx.getContextUsage();
		const modelLabel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : 'no model';
		const sessionId = ctx.sessionManager.getSessionId();
		const version = readPieVersion();

		await ctx.ui.custom<void>(
			(tui, theme, _keybindings, done) =>
				new PieDashboardOverlay(
					tui,
					theme,
					resources,
					usage,
					context,
					modelLabel,
					sessionId,
					version,
					() => done(undefined)
				),
			{
				overlay: true,
				overlayOptions: {
					anchor: 'center',
					width: OVERLAY_WIDTH,
					maxHeight: OVERLAY_MAX_HEIGHT,
					margin: 1
				}
			}
		);
	} finally {
		dashboardOpen = false;
	}
}
