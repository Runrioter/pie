import type { Theme } from '@earendil-works/pi-coding-agent';
import type { Component, TUI } from '@earendil-works/pi-tui';

export type SideTab = 'main' | 'side';

export type SideTabState = {
	open: boolean;
	opening: boolean;
	active: SideTab;
	streaming: boolean;
	switchTab?: (tab: SideTab) => void;
	submit?: (text: string) => void;
	closeSide?: () => void;
	createStatusWidget?: (tui: TUI, theme: Theme) => Component;
};

const SIDE_TABS_KEY = Symbol.for('@megorich/pie/side-tabs');

export function getSideTabState(): SideTabState {
	const globalState = globalThis as Record<symbol, SideTabState | undefined>;
	let state = globalState[SIDE_TABS_KEY];
	if (!state) {
		state = { open: false, opening: false, active: 'main', streaming: false };
		globalState[SIDE_TABS_KEY] = state;
	}
	return state;
}

export function closeActiveSideChat(): void {
	const state = getSideTabState();
	const close = state.closeSide;
	if (close) close();
	state.switchTab = undefined;
	state.submit = undefined;
	state.closeSide = undefined;
	state.open = false;
	state.opening = false;
	state.active = 'main';
	state.streaming = false;
}

export function resetSideTabState(): void {
	closeActiveSideChat();
	getSideTabState().createStatusWidget = undefined;
}
