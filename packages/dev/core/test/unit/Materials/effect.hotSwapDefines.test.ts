import { Effect } from "core/Materials/effect";
import { describe, expect, it, vi } from "vitest";

/** The comparison values as the materials computed them from the defines text on every comparison */
const reference = (defines: string) => ({
    mrtCount: defines.match(/^#define SCENE_MRT_COUNT (\d+)$/m)?.[1],
    shadowCubes: (defines.match(/^#define SHADOWCUBE\d+.*$/gm) ?? []).join("\n"),
});

/** An effect with the given defines text, without an engine to compile it */
const effectWith = (defines: string) => Object.assign(Object.create(Effect.prototype), { defines, _hotSwapDefines: null }) as Effect;

describe("Effect._getHotSwapDefines", () => {
    it.each([
        ["", "no defines"],
        ["#define PREPASS\n#define SCENE_MRT_COUNT 3\n#define NUM_BONE_INFLUENCERS 0", "a render target count"],
        ["#define SHADOW0\n#define SHADOWCUBE0\n#define SHADOWCUBE2 1\n#define SHADOWPCF0", "cube shadow lines"],
        ["#define SCENE_MRT_COUNT 2 \n#define SCENE_MRT_COUNT 4\n#define XSHADOWCUBE1\n #define SHADOWCUBE3\n#define SHADOWCUBE5", "near misses"],
    ])("gives the values of the regular expressions (%#: %s)", (defines) => {
        const { mrtCount, shadowCubes } = effectWith(defines)._getHotSwapDefines();
        expect({ mrtCount, shadowCubes }).toEqual(reference(defines));
    });

    it("reads the defines once per defines text", () => {
        const effect = effectWith("#define SCENE_MRT_COUNT 2\n#define SHADOWCUBE1");
        const replaced = "#define SCENE_MRT_COUNT 5";
        const expected = { ...reference(replaced), defines: replaced };
        const match = vi.spyOn(String.prototype, "match");
        const first = effect._getHotSwapDefines();
        expect(effect._getHotSwapDefines()).toBe(first);
        expect(match).toHaveBeenCalledTimes(2);

        // Effect fallbacks replace the defines text: the values follow it
        effect.defines = replaced;
        expect(effect._getHotSwapDefines()).toEqual(expected);
        expect(match).toHaveBeenCalledTimes(4);
        match.mockRestore();
    });
});
