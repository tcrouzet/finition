export function hasResponseText(text: unknown): text is string {
	return typeof text === "string" && /[^\s\p{Cf}]/u.test(text);
}
