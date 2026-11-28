import { afterEach, describe, expect, it, vi } from "vitest";
import { Process, ShaderProcessingCache } from "core/Engines/Processors/shaderProcessor";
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
});
