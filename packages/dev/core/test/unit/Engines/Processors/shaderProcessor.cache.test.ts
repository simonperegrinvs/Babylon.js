import { afterEach, describe, expect, it, vi } from "vitest";
import { _FunctionContainer, Process, ProcessIncludes, ShaderProcessingCache } from "core/Engines/Processors/shaderProcessor";
import { ShaderCodeCursor } from "core/Engines/Processors/shaderCodeCursor";
import { type IShaderProcessor } from "core/Engines/Processors/iShaderProcessor";
import { ShaderStore } from "core/Engines/shaderStore";
import { WebGL2ShaderProcessor } from "core/Engines/WebGL/webGL2ShaderProcessors";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import "core/Shaders/pbr.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/shadowMap.fragment";
import "core/ShadersWGSL/pbr.vertex";
import "core/ShadersWGSL/pbr.fragment";

interface IRun {
    source: string;
    defines: string[];
    isFragment: boolean;
    language: ShaderLanguage;
    store: { [key: string]: string };
    indexParameters?: any;
    supportsUniformBuffers?: boolean;
}

/** The processed code, the code before migration and the symbols the code defined, as Process gives them */
const run = (input: IRun) => {
    let fromCode: { [key: string]: string } = {};
    let preprocessors: { [key: string]: string } = {};
    let processor: IShaderProcessor;
    if (input.language === ShaderLanguage.GLSL) {
        const webGL2 = new WebGL2ShaderProcessor();
        processor = webGL2;
        const postProcessor = webGL2.postProcessor.bind(webGL2);
        webGL2.postProcessor = (code, defines, isFragment, context, parameters, pre?: any, fromCodeSymbols?: any) => {
            preprocessors = { ...pre };
            fromCode = { ...fromCodeSymbols };
            return postProcessor(code, defines, isFragment, context, parameters);
        };
    } else {
        processor = {
            shaderLanguage: ShaderLanguage.WGSL,
            noPrecision: true,
            postProcessor: (code: string, _defines: string[], _isFragment: boolean, _context: any, _parameters: any, pre: any, fromCodeSymbols: any) => {
                preprocessors = { ...pre };
                fromCode = { ...fromCodeSymbols };
                return code;
            },
        } as unknown as IShaderProcessor;
    }
    const options = {
        defines: input.defines.map((define) => "#define " + define),
        indexParameters: input.indexParameters ?? { maxSimultaneousLights: 4, maxSimultaneousMorphTargets: 0 },
        isFragment: input.isFragment,
        shouldUseHighPrecisionShader: true,
        supportsUniformBuffers: input.supportsUniformBuffers ?? true,
        shadersRepository: "",
        includesShadersStore: input.store,
        processor,
        version: "300",
        platformName: "WEBGL2",
        processingContext: null,
        isNDCHalfZRange: false,
        useReverseDepthBuffer: false,
    };
    let result: { code: string; beforeMigration: string } | undefined;
    Process(input.source, options as any, (code, beforeMigration) => (result = { code, beforeMigration }));
    expect(result).toBeDefined();
    return { ...result!, preprocessors, fromCode };
};

const PbrDefines = [
    [],
    ["NORMAL", "UV1", "LIGHT0", "POINTLIGHT0", "SHADOW0", "SHADOWPCF0", "SHADOWS", "NUM_SAMPLES 4", "ALBEDO", "ALBEDODIRECTUV 1", "PREPASS", "SCENE_MRT_COUNT 3"],
    ["NORMAL", "UV1", "UV2", "LIGHT0", "DIRLIGHT0", "LIGHT1", "SPOTLIGHT1", "SHADOW1", "SHADOWCUBE1", "NUM_BONE_INFLUENCERS 4", "BonesPerMesh 30", "INSTANCES", "THIN_INSTANCES"],
    ["NORMAL", "TANGENT", "BUMP", "BUMPDIRECTUV 1", "REFLECTION", "REFLECTIONMAP_CUBIC", "USESPHERICALFROMREFLECTIONMAP", "MORPHTARGETS", "NUM_MORPH_INFLUENCERS 2", "FOG", "ALPHATEST"],
];

/** Runs every input without the caches, then twice with them (in another order), and expects the same results */
const expectSameWithCache = (inputs: IRun[]) => {
    ShaderProcessingCache.MaxEntries = 0;
    ShaderProcessingCache.Clear();
    const expected = inputs.map(run);
    ShaderProcessingCache.MaxEntries = 32;
    const decompositions = vi.spyOn(ShaderCodeCursor.prototype, "lines", "set");
    for (const order of [inputs.map((_, index) => index), inputs.map((_, index) => inputs.length - 1 - index)]) {
        for (const index of order) {
            expect(run(inputs[index])).toEqual(expected[index]);
        }
    }
    const count = decompositions.mock.calls.length;
    decompositions.mockRestore();
    return { expected, decompositions: count };
};

describe("Shader processing caches", () => {
    afterEach(() => {
        ShaderProcessingCache.MaxEntries = 32;
        ShaderProcessingCache.Clear();
    });

    it.each([
        ["GLSL", ShaderLanguage.GLSL, ShaderStore.ShadersStore, ShaderStore.IncludesShadersStore],
        ["WGSL", ShaderLanguage.WGSL, ShaderStore.ShadersStoreWGSL, ShaderStore.IncludesShadersStoreWGSL],
    ])("gives the same PBR code for every defines set (%s)", (_name, language, shaders, store) => {
        const inputs: IRun[] = [];
        for (const defines of PbrDefines) {
            inputs.push({ source: shaders["pbrVertexShader"], defines, isFragment: false, language, store });
            inputs.push({ source: shaders["pbrPixelShader"], defines, isFragment: true, language, store });
        }
        const { expected, decompositions } = expectSameWithCache(inputs);
        // The vertex and the fragment source are each decomposed once for all the defines sets
        expect(decompositions).toBe(2);
        expect(new Set(expected.map((result) => result.code)).size).toBe(inputs.length);
    });

    it("gives the same shadow map code with and without uniform buffers and with more lights", () => {
        const inputs: IRun[] = [];
        for (const supportsUniformBuffers of [true, false]) {
            for (const maxSimultaneousLights of [4, 8]) {
                for (const defines of [[], ["NUM_BONE_INFLUENCERS 4", "BonesPerMesh 20", "INSTANCES"], ["ALPHATEXTURE", "UV1", "DEPTHCLAMP"]]) {
                    for (const isFragment of [false, true]) {
                        inputs.push({
                            source: ShaderStore.ShadersStore[isFragment ? "shadowMapPixelShader" : "shadowMapVertexShader"],
                            defines,
                            isFragment,
                            language: ShaderLanguage.GLSL,
                            store: ShaderStore.IncludesShadersStore,
                            supportsUniformBuffers,
                            indexParameters: { maxSimultaneousLights, maxSimultaneousMorphTargets: 0 },
                        });
                    }
                }
            }
        }
        expectSameWithCache(inputs);
    });

    /** Includes with replacements and index ranges, and code that defines preprocessor symbols in its branches */
    const syntheticStore = {
        lightDecl: "uniform vec4 vLightData{X};\n#ifdef LIGHT{X}\n#define LIGHTCOUNT_{X} {X}\nfloat light{X}(float v) { return v * {X}.0; }\n#endif\n",
        valueFragment: "float NAME = VALUE;\n",
        lightUboDeclaration: "uniform Light{X} { vec4 vLightData; } light{X};\n",
        lightFragmentDeclaration: "uniform vec4 light{X}.vLightData;\n",
        nested: "#include<valueFragment>(NAME,nestedValue,VALUE,3.0)\n#ifdef NESTED\n#define FROM_NESTED 1\n#endif\n",
    };
    const syntheticSource = [
        "#define BASE 2",
        "#include<lightDecl>[0..maxLights]",
        "#include<valueFragment>(NAME,first,VALUE,1.0)",
        "#include<valueFragment>(NAME,second,VALUE,2.0)",
        "#include<__decl__lightFragment>[1]",
        "#include<nested>",
        "#if BASE == 2 && defined(LIGHT1)",
        "#define BOTH",
        "float both; // comment ( with a parenthesis",
        "#elif defined(LIGHT0)",
        "#define ONLY0 3",
        "#else",
        "#define NONE",
        "#endif",
        "#ifdef BOTH",
        "float bothSeen; float second2 = 1.0; for (int i = 0;; i++) { break; }",
        "#endif",
        "#if ONLY0 > 2",
        "float only0Seen;",
        "#endif",
        "/* a block comment (",
        "spanning lines ; */ float afterComment;",
        "void main(void) {",
        "#ifdef FROM_NESTED",
        "gl_FragColor = vec4(1.);",
        "#endif",
        "}",
    ].join("\n");

    it.each([
        ["GLSL", ShaderLanguage.GLSL],
        ["WGSL", ShaderLanguage.WGSL],
    ])("gives the same code and symbols for includes with index parameters and code that defines symbols (%s)", (_name, language) => {
        const inputs: IRun[] = [];
        for (const defines of [[], ["LIGHT0"], ["LIGHT1"], ["LIGHT0", "LIGHT1", "NESTED"], ["BASE 3", "LIGHT1"]]) {
            for (const supportsUniformBuffers of [true, false]) {
                inputs.push({ source: syntheticSource, defines, isFragment: true, language, store: syntheticStore, indexParameters: { maxLights: 3 }, supportsUniformBuffers });
            }
        }
        const { expected } = expectSameWithCache(inputs);
        expect(expected.map((result) => Object.keys(result.fromCode).sort().join(","))).toContain("BASE,BOTH,FROM_NESTED,LIGHTCOUNT_0,LIGHTCOUNT_1");
        expect(expected[0].code).toContain("float first = 1.0;");
        expect(expected[0].code).toContain("float nestedValue = 3.0;");
    });

    it("keeps at most MaxEntries decomposed sources, the most recently used, until cleared", () => {
        const sources = ["#ifdef A\nfloat a;\n#endif\n", "#ifdef B\nfloat b;\n#endif\n", "#ifdef C\nfloat c;\n#endif\n"];
        const process = (source: string) => run({ source, defines: ["A", "B"], isFragment: true, language: ShaderLanguage.WGSL, store: {} });
        ShaderProcessingCache.MaxEntries = 2;
        const decompositions = vi.spyOn(ShaderCodeCursor.prototype, "lines", "set");
        const count = (action: () => void) => {
            decompositions.mockClear();
            action();
            return decompositions.mock.calls.length;
        };

        expect(count(() => sources.forEach(process))).toBe(3);
        // A was dropped first; B and C are kept
        expect(count(() => process(sources[1]))).toBe(0);
        expect(count(() => process(sources[2]))).toBe(0);
        expect(count(() => process(sources[0]))).toBe(1);
        // B is now the least recently used
        expect(count(() => process(sources[1]))).toBe(1);

        ShaderProcessingCache.Clear();
        expect(count(() => process(sources[1]))).toBe(1);
        // Disabled: nothing is kept
        ShaderProcessingCache.MaxEntries = 0;
        ShaderProcessingCache.Clear();
        expect(count(() => process(sources[1]))).toBe(1);
        expect(count(() => process(sources[1]))).toBe(1);
        decompositions.mockRestore();
    });

    describe("include expansions", () => {
        const expand = (source: string, store: { [key: string]: string }, indexParameters: any, supportsUniformBuffers = true) => {
            let result: string | undefined;
            ProcessIncludes(source, { includesShadersStore: store, indexParameters, supportsUniformBuffers, shadersRepository: "repo/" } as any, (code: string) => (result = code));
            return result;
        };
        const uncached = (...args: Parameters<typeof expand>) => {
            const maxEntries = ShaderProcessingCache.MaxEntries;
            ShaderProcessingCache.MaxEntries = 0;
            ShaderProcessingCache.Clear();
            const result = expand(...args);
            ShaderProcessingCache.MaxEntries = maxEntries;
            return result;
        };

        it("reuses an expansion only while the includes, index parameters and uniform buffer support it read are unchanged", () => {
            const store: { [key: string]: string } = { ...syntheticStore };
            const parameters = { maxLights: 3, unused: 1 };
            const exec = vi.spyOn(RegExp.prototype, "exec");
            const expandCounted = (supportsUniformBuffers = true) => {
                exec.mockClear();
                const result = expand(syntheticSource, store, parameters, supportsUniformBuffers);
                return { result, expanded: exec.mock.calls.length > 0 };
            };

            const first = expandCounted();
            expect(first.expanded).toBe(true);
            expect(expandCounted()).toEqual({ result: first.result, expanded: false });

            // A parameter or include the expansion did not read changes nothing
            parameters.unused = 2;
            store.unrelated = "float unrelated;\n";
            expect(expandCounted()).toEqual({ result: first.result, expanded: false });

            const checks: [string, () => void][] = [
                ["index parameter", () => (parameters.maxLights = 2)],
                ["nested include", () => (store.valueFragment = "float NAME = VALUE * 2.0;\n")],
                ["include", () => (store.lightDecl = store.lightDecl + "float extra{X};\n")],
            ];
            for (const [_name, change] of checks) {
                // Kept before the change (the uncached reference below empties the caches)
                expand(syntheticSource, store, parameters);
                expect(expandCounted().expanded).toBe(false);
                change();
                const changed = expandCounted();
                expect(changed.expanded).toBe(true);
                expect(changed.result).not.toBe(first.result);
                expect(changed.result).toBe(uncached(syntheticSource, store, parameters));
            }

            const withoutUbo = expand(syntheticSource, store, parameters, false);
            expect(withoutUbo).toBe(uncached(syntheticSource, store, parameters, false));
            expect(withoutUbo).not.toBe(expand(syntheticSource, store, parameters, true));
            exec.mockRestore();
        });

        it("does not keep an expansion that loaded an include", () => {
            const store: { [key: string]: string } = { valueFragment: syntheticStore.valueFragment };
            const loadFile = vi.spyOn(_FunctionContainer, "loadFile").mockImplementation((url: string, onSuccess: (data: string) => void) => {
                onSuccess(url.endsWith("loaded.fx") ? "float loaded;\n#include<valueFragment>(NAME,inner,VALUE,4.0)\n" : "");
                return {} as any;
            });
            const source = "#include<loaded>\n#include<valueFragment>(NAME,outer,VALUE,5.0)\n";
            const expected = expand(source, store, {});
            expect(expected).toContain("float loaded;\nfloat inner = 4.0;\n");
            expect(expected).toContain("float outer = 5.0;");
            expect(expected).not.toContain("#include");
            expect(loadFile).toHaveBeenCalledTimes(1);
            expect(loadFile.mock.calls[0][0]).toBe("repo/ShadersInclude/loaded.fx");

            delete store.loaded;
            expect(expand(source, store, {})).toBe(expected);
            expect(loadFile).toHaveBeenCalledTimes(2);
            expect(expand(source, store, {})).toBe(expected);
            expect(loadFile).toHaveBeenCalledTimes(2);
            loadFile.mockRestore();
        });
    });
});
