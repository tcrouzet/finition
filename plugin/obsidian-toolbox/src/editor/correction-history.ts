import { StateEffect, Transaction, type Text } from "@codemirror/state";
import { history, invertedEffects, isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import type { CorrectionGroup, CorrectionHost } from "./corrections";
import { applyCorrectionResolution, type CorrectionResolution } from "../text/corrections";

export { mapCorrections } from "../text/corrections";

const epochs = new WeakMap<CorrectionHost, object>();
const epoch = (host: CorrectionHost): object => {
	let value = epochs.get(host);
	if (!value) epochs.set(host, value = {});
	return value;
};

export function resetCorrectionHistory(host: CorrectionHost): void {
	epochs.set(host, {});
}

const resolution = StateEffect.define<CorrectionResolution & { host: CorrectionHost; epoch: object }>({
	map: (value, changes) => ({ ...value, from: changes.mapPos(value.from, -1) }),
});

export const correctionHistory = [
	history({ minDepth: 10 }),
	invertedEffects.of(transaction => transaction.effects.flatMap(effect => effect.is(resolution)
		? [resolution.of({ ...effect.value, restore: !effect.value.restore })] : [])),
];

export function resolveCorrection(view: EditorView, host: CorrectionHost, decision: CorrectionGroup | CorrectionGroup[], accept: boolean): void {
	const groups = Array.isArray(decision) ? decision : [decision];
	if (!groups.length) return;
	// L’historique natif mémorise la sélection avant la décision.
	view.dispatch({ selection: { anchor: groups[0].delFrom }, annotations: Transaction.addToHistory.of(false) });
	view.dispatch({
		changes: accept ? groups.map(group => ({ from: group.delFrom, to: group.delTo, insert: group.insText ?? "" })) : undefined,
		effects: groups.map(group => resolution.of({ host, epoch: epoch(host), group: { ...group }, from: group.delFrom, restore: false })),
		annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.toolbox-correction")],
	});
}

export function applyCorrectionHistory(host: CorrectionHost, transactions: readonly Transaction[], document: Text): void {
	for (const transaction of transactions) for (const effect of transaction.effects) {
		if (!effect.is(resolution)) continue;
		const value = effect.value;
		if (value.host !== host || value.epoch !== epoch(host)) continue;
		const groups = applyCorrectionResolution(host.groups, value, document);
		if (groups === host.groups) continue;
		host.groups = groups;
		host.version++;
	}
}
