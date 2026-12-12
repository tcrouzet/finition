import { sentenceRanges, trimRange } from "../text/clause-split";
import type { CorrectionGroup } from "../text/corrections";
import { linkRanges, mergeRanges } from "../text/markdown-links";
import { markdownExclusionRanges } from "../text/markdown-tags";
import { annotationRanges, htmlTagRanges } from "../text/annotations";

const rewriteThreshold = 0.5;
const sentenceGap = /^[^\S\n]*(?:\n[^\S\n]*)?$/u;
const wordCount = (text: string) => text.match(/[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0;

export interface ReviewGroup extends CorrectionGroup {
	members?: CorrectionGroup[];
}

export function reviewSequences(source: string, groups: CorrectionGroup[]): ReviewGroup[] {
	const sorted = [...groups].sort((a, b) => a.delFrom - b.delFrom || a.delTo - b.delTo);
	if (!sorted.some(g => /[\p{L}\p{N}]/u.test(g.delText + (g.insText ?? "")))) return sorted;
	const protectedRanges = mergeRanges([...linkRanges(source), ...markdownExclusionRanges(source),
		...[...annotationRanges(source), ...htmlTagRanges(source)].map(({ from, to }): [number, number] => [from, to])]);
	const result: ReviewGroup[] = [];
	let next = 0, protectedIndex = 0;
	const sentences = sentenceRanges(source).map(([start, end]) => trimRange(source, start, end)).filter(([from, to]) => from < to);
	for (let i = 0; i < sentences.length; i++) {
		const [from, sentenceEnd] = sentences[i];
		let to = sentenceEnd;
		while (next < sorted.length && sorted[next].delFrom < from && sorted[next].delTo <= from) result.push(sorted[next++]);
		if (next === sorted.length) break;
		const first = next;
		while (next < sorted.length && sorted[next].delFrom <= to) {
			const edit = sorted[next];
			// A replacement can remove the boundary between two original sentences.
			while (edit.delFrom < to && edit.delTo > to && i + 1 < sentences.length && sentenceGap.test(source.slice(to, sentences[i + 1][0]))) {
				to = sentences[++i][1];
			}
			if (edit.delTo > to) break;
			next++;
		}
		if (first === next) continue;
		const members = sorted.slice(first, next);
		while (protectedIndex < protectedRanges.length && protectedRanges[protectedIndex][1] <= from) protectedIndex++;
		if (members[0].delFrom < from || (next < sorted.length && sorted[next].delFrom < to) ||
			(protectedIndex < protectedRanges.length && protectedRanges[protectedIndex][0] < to)) {
			result.push(...members);
			continue;
		}
		const original = source.slice(from, to);
		let removed = 0, added = 0, cursor = from, revised = "";
		for (const g of members) {
			removed += wordCount(g.delText);
			added += wordCount(g.insText ?? "");
			revised += source.slice(cursor, g.delFrom) + (g.insText ?? "");
			cursor = g.delTo;
		}
		const changed = Math.max(removed, added);
		if (!changed || changed < rewriteThreshold * (wordCount(original) - removed + changed)) {
			result.push(...members);
			continue;
		}
		revised += source.slice(cursor, to);
		const previous = result[result.length - 1];
		const gap = previous?.members ? source.slice(previous.delTo, from) : "";
		if (previous?.members && sentenceGap.test(gap)) {
			previous.delText += gap + original;
			previous.insText = (previous.insText ?? "") + gap + revised;
			previous.delTo = to;
			previous.members.push(...members);
		} else {
			result.push({ id: members[0].id, delFrom: from, delTo: to, delText: original, insText: revised || null, members });
		}
	}
	while (next < sorted.length) result.push(sorted[next++]);
	return result;
}
