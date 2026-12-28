import type { HideNotesMutation } from "../graphql";

/** A processed batch can succeed while individual paths were refused. */
export function refusedHides(result: HideNotesMutation["hideNotes"]): string[] {
	if ("message" in result) throw new Error(`Hide failed: ${result.message}`);
	if (!result.success || !Array.isArray(result.hashMismatches)) {
		throw new Error("Server did not confirm conditional hides");
	}
	return result.hashMismatches.map(({ path }) => path);
}
