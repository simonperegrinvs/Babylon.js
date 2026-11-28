import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { PrePassRenderer } from "core/Rendering/prePassRenderer";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Rendering/prePassRendererSceneComponent";

/**
 * PrePassRenderer._update decides whether the image processing is applied by a post process. It assigns the configuration
 * once, so an update that ends in the state it started from notifies none of the configuration's observers.
 */
describe("PrePassRenderer update", function () {
    let engine: Engine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(function () {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        camera = new FreeCamera("camera", new Vector3(0, 0, -20), scene);
        new HemisphericLight("light", Vector3.Up(), scene);
        vi.spyOn(PrePassRenderer.prototype, "isSupported", "get").mockReturnValue(true);
    });

    afterEach(async function () {
        vi.restoreAllMocks();
        await scene.whenReadyAsync();
        engine.dispose();
    });

    /** Stands for an image processing post process on the camera, as PrePassRenderer._hasImageProcessing sees one */
    const imageProcessingPostProcess = { getClassName: () => "ImageProcessingPostProcess", setPrePassRenderer: () => false } as unknown as PostProcess;

    it("notifies the image processing observers only when applyByPostProcess changes", () => {
        const renderer = scene.enablePrePassRenderer()!;
        expect(renderer).toBeTruthy();
        const configuration = scene.imageProcessingConfiguration;
        const notified: boolean[] = [];
        configuration.onUpdateParameters.add((value) => notified.push(value.applyByPostProcess));
        const update = () => {
            notified.length = 0;
            renderer.markAsDirty();
            renderer.update();
            return notified.slice();
        };

        camera._postProcesses.push(imageProcessingPostProcess);
        expect(update()).toEqual([true]);
        expect(update()).toEqual([]);
        expect(configuration.applyByPostProcess).toBe(true);

        camera._postProcesses.length = 0;
        expect(update()).toEqual([false]);
        expect(update()).toEqual([]);
        expect(configuration.applyByPostProcess).toBe(false);
    });

    it("still marks every material pre-pass dirty, in one walk over the meshes", () => {
        const renderer = scene.enablePrePassRenderer()!;
        const materials = [new StandardMaterial("a", scene), new StandardMaterial("b", scene)];
        const meshes = materials.map((material, index) => {
            const mesh = MeshBuilder.CreateBox("box" + index, {}, scene);
            mesh.material = material;
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0], false);
            return mesh;
        });
        const defines = meshes.map((mesh) => mesh.subMeshes[0]._drawWrapper.defines as MaterialDefines);
        defines.forEach((entry) => entry.markAsProcessed());

        const marks = vi.spyOn(Material.prototype, "markAsDirty");
        const oneWalk = vi.spyOn(Material.prototype, "_markAllSubMeshesAsDirtyInOneWalk");
        renderer.markAsDirty();
        renderer.update();
        expect(defines.map((entry) => entry._arePrePassDirty)).toEqual([true, true]);
        expect(defines.map((entry) => entry._areImageProcessingDirty)).toEqual([false, false]);
        expect(oneWalk).toHaveBeenCalledTimes(1);
        expect(oneWalk.mock.calls[0][0]).toBe(scene);
        expect(oneWalk.mock.calls[0][2]).toBe(Material.PrePassDirtyFlag);
        expect(marks).not.toHaveBeenCalled();
    });
});
