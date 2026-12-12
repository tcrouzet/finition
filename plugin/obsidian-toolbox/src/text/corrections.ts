import type { DiffGroup } from "./diff";

export interface CorrectionGroup extends DiffGroup {
	id: number;
}

export interface CorrectionResolution {
	group: CorrectionGroup;
	from: number;
	restore: boolean;
}

export interface CorrectionDocument {
	readonly length: number;
	sliceString(from: number, to: number): string;
}

interface CorrectionChanges {
	mapPos(position: number, association: number): number;
	iterChangedRanges?(visit: (from: number, to: number) => void): void;
}

export function mapCorrections<T extends DiffGroup>(groups: T[], changes: CorrectionChanges): T[] {
	if (!groups.length) return groups;
	const edited: Array<[number, number]> = [];
	changes.iterChangedRanges?.((from, to) => edited.push([from, to]));
	const remaining: T[] = [];
	for (const group of groups) {
		if (edited.some(([from, to]) => from < group.delTo && to > group.delFrom)) continue;
		const delFrom = changes.mapPos(group.delFrom, 1);
		const insertion = group.delFrom === group.delTo;
		const delTo = insertion ? delFrom : changes.mapPos(group.delTo, -1);
		if (insertion ? group.insText : delTo - delFrom === group.delTo - group.delFrom) {
			remaining.push({ ...group, delFrom, delTo });
		}
	}
	return remaining;
}

export function correctionChange(group: DiffGroup, accept: boolean): { from: number; to: number; insert: string } | undefined {
	return accept ? { from: group.delFrom, to: group.delTo, insert: group.insText ?? "" } : undefined;
}

// Rejouer une décision ne doit pas restaurer une suggestion sur un autre texte.
export function applyCorrectionResolution<T extends CorrectionGroup>(groups: T[], resolution: CorrectionResolution & { group: T }, document: CorrectionDocument): T[] {
	const group = { ...resolution.group, delFrom: resolution.from, delTo: resolution.from + resolution.group.delText.length };
	if (resolution.restore && (group.delFrom < 0 || group.delTo > document.length || document.sliceString(group.delFrom, group.delTo) !== group.delText)) return groups;
	const remaining = groups.filter(item => item.id !== group.id);
	if (resolution.restore) remaining.push(group);
	return remaining.sort((a, b) => a.delFrom - b.delFrom || a.delTo - b.delTo);
}
