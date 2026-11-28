import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Vector3 } from "core/Maths/math.vector";
import { ImageProcessingConfiguration } from "core/Materials/imageProcessingConfiguration";
import { Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/AbstractEngine/abstractEngine.renderPass";

/** A material that does its own marking: it can not share the walk and must still be marked */
class CountingMaterial extends StandardMaterial {
    public flags: number[] = [];
    public override markAsDirty(flag: number): void {
        this.flags.push(flag);
        super.markAsDirty(flag);
    }
}

const DirtyFields = [
    "_areLightsDirty",
    "_areAttributesDirty",
    "_areTexturesDirty",
    "_areFresnelDirty",
    "_areMiscDirty",
    "_arePrePassDirty",
    "_areImageProcessingDirty",
] as const;

/**
 * Scene.markAllMaterialsAsDirty and the image processing notifications mark the materials in one walk over the meshes. They
 * must leave exactly the same defines dirty, with the same parts, as one Material.markAsDirty (one walk) per material.
 */
describe("Material dirty marking in one walk", function () {
    let engine: Engine;
    let scene: Scene;
    let main: number;
    let pass: number;

    beforeEach(function () {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -20), scene);
        new HemisphericLight("light", Vector3.Up(), scene);
        main = engine.currentRenderPassId;
        pass = engine.createRenderPassId("pass");
    });

    afterEach(async function () {
        vi.restoreAllMocks();
        await scene.whenReadyAsync();
        engine.dispose();
    });

    const box = (name: string, material: Nullable<Material> = null) => {
        const mesh = MeshBuilder.CreateBox(name, {}, scene);
        mesh.material = material;
        return mesh;
    };

    const withTwoSubMeshes = (name: string, material: Nullable<Material>) => {
        const mesh = box(name);
        const vertexCount = mesh.getTotalVertices();
        mesh.subMeshes = [];
        new SubMesh(0, 0, vertexCount, 0, 18, mesh);
        new SubMesh(1, 0, vertexCount, 18, 18, mesh);
        mesh.material = material;
        return mesh;
    };

    /** Creates the draw wrappers of the mesh's submeshes for the render pass */
    const prepare = (mesh: AbstractMesh, renderPassId = main) => {
        const previous = engine.currentRenderPassId;
        engine.currentRenderPassId = renderPassId;
        for (const subMesh of mesh.subMeshes) {
            subMesh.getMaterial(true, renderPassId)?.isReadyForSubMesh(mesh, subMesh, false);
        }
        engine.currentRenderPassId = previous;
    };

    const allDefines = (scenes = [scene]) => {
        const list: { id: string; defines: MaterialDefines }[] = [];
        for (const mesh of scenes.flatMap((each) => each.meshes)) {
            mesh.subMeshes?.forEach((subMesh, index) =>
                subMesh._drawWrappers.forEach((drawWrapper, passId) => {
                    const defines = drawWrapper?.defines as MaterialDefines;
                    if (defines?.markAllAsDirty) {
                        list.push({ id: `${mesh.name}.${index}${passId === main ? "" : "@pass"}`, defines });
                    }
                })
            );
        }
        return list;
    };

    /** The defines left dirty by the action, with their dirty parts */
    const dirtiedBy = (action: () => void, scenes = [scene]) => {
        const list = allDefines(scenes);
        list.forEach((entry) => entry.defines.markAsProcessed());
        action();
        return list
            .filter((entry) => entry.defines.isDirty)
            .map((entry) => `${entry.id}:${DirtyFields.filter((field) => entry.defines[field]).join(",")}`)
            .sort();
    };

    /** The reference: one markAsDirty, so one walk over the meshes, per material */
    const perMaterial = (flag: number, predicate?: (material: Material) => boolean) => () => {
        for (const material of scene.materials) {
            if (!predicate || predicate(material)) {
                material.markAsDirty(flag);
            }
        }
    };

    /** A scene with shared and unshared meshes, multi-materials, render pass overrides and the default material */
    const buildScene = () => {
        const a = new StandardMaterial("a", scene);
        const b = new PBRMaterial("b", scene);
        const c = new StandardMaterial("c", scene);
        const d = new PBRMaterial("d", scene);
        const multi = new MultiMaterial("multi", scene);
        multi.subMaterials.push(c, a);
        const meshes = [box("a1", a), box("a2", a), box("b1", b), box("noMaterial"), withTwoSubMeshes("multi", multi)];
        const passMesh = box("pass", d);
        passMesh.setMaterialForRenderPass(pass, a);
        const passMulti = withTwoSubMeshes("passMulti", b);
        passMulti.setMaterialForRenderPass(pass, multi);
        for (const mesh of [...meshes, passMesh, passMulti]) {
            prepare(mesh);
            prepare(mesh, pass);
        }
        return { a, b, c, d, multi };
    };

    it.each([
        ["textures", Material.TextureDirtyFlag],
        ["lights", Material.LightDirtyFlag],
        ["misc and attributes", Material.MiscDirtyFlag | Material.AttributesDirtyFlag],
        ["pre-pass", Material.PrePassDirtyFlag],
        ["image processing", Material.ImageProcessingDirtyFlag],
        ["all", Material.AllDirtyFlag],
    ])("marks the same defines as one walk per material (%s)", (_name, flag) => {
        buildScene();
        const expected = dirtiedBy(perMaterial(flag));
        expect(expected.length).toBeGreaterThan(10);
        const walks = vi.spyOn(Material.prototype as any, "_markAllSubMeshesAsDirty");
        const oneWalk = vi.spyOn(Material.prototype, "_markAllSubMeshesAsDirtyInOneWalk");
        expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(flag))).toEqual(expected);
        expect(walks).not.toHaveBeenCalled();
        expect(oneWalk).toHaveBeenCalledTimes(1);
    });

    it("marks the same defines with a predicate, through every render pass that resolves to the chosen materials", () => {
        const { a, multi } = buildScene();
        const predicate = (material: Material) => material === a || material === multi;
        const expected = dirtiedBy(perMaterial(Material.TextureDirtyFlag, predicate));
        expect(expected).toEqual(["a1.0:_areTexturesDirty", "a1.0@pass:_areTexturesDirty", "a2.0:_areTexturesDirty", "a2.0@pass:_areTexturesDirty", "multi.1:_areTexturesDirty", "multi.1@pass:_areTexturesDirty", "pass.0@pass:_areTexturesDirty", "passMulti.1@pass:_areTexturesDirty"]);
        expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag, predicate))).toEqual(expected);
    });

    it("leaves out the blocked materials and does nothing while the scene blocks the mechanism", () => {
        const { a, b } = buildScene();
        a.blockDirtyMechanism = true;
        const expected = dirtiedBy(perMaterial(Material.MiscDirtyFlag));
        expect(expected.some((entry) => entry.startsWith("a1."))).toBe(false);
        expect(expected.some((entry) => entry.startsWith("b1."))).toBe(true);
        expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(Material.MiscDirtyFlag))).toEqual(expected);

        b.blockDirtyMechanism = true;
        scene.blockMaterialDirtyMechanism = true;
        expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(Material.AllDirtyFlag))).toEqual([]);
        // Unblocking the scene marks everything that is not blocked, as before
        const unblocked = dirtiedBy(() => (scene.blockMaterialDirtyMechanism = false));
        scene.blockMaterialDirtyMechanism = true;
        scene._forceBlockMaterialDirtyMechanism(false);
        expect(unblocked).toEqual(dirtiedBy(perMaterial(Material.AllDirtyFlag)));
        expect(unblocked.some((entry) => entry.startsWith("a1.") || entry.startsWith("b1."))).toBe(false);
    });

    it("lets a material that overrides markAsDirty mark itself", () => {
        buildScene();
        const own = new CountingMaterial("own", scene);
        const mesh = box("own", own);
        prepare(mesh);
        const expected = dirtiedBy(perMaterial(Material.TextureDirtyFlag));
        own.flags.length = 0;
        expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag))).toEqual(expected);
        expect(expected).toContain("own.0:_areTexturesDirty");
        expect(own.flags).toEqual([Material.TextureDirtyFlag]);
    });

    /** A second scene with one mesh and its material, whose draw wrapper is prepared */
    const otherScene = (materialName: string) => {
        const other = new Scene(engine);
        new FreeCamera("otherCamera", new Vector3(0, 0, -20), other);
        const material = new StandardMaterial(materialName, other);
        const mesh = MeshBuilder.CreateBox(materialName, {}, other);
        mesh.material = material;
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0], false);
        return { other, material };
    };

    it("lets a material of another scene added to the scene's list mark its own scene's meshes", () => {
        buildScene();
        const { other, material: foreign } = otherScene("foreign");
        scene.addMaterial(foreign);
        expect(scene.materials).toContain(foreign);
        expect(foreign.getScene()).toBe(other);

        const both = [scene, other];
        for (const flag of [Material.TextureDirtyFlag, Material.AllDirtyFlag]) {
            const expected = dirtiedBy(perMaterial(flag), both);
            expect(expected.some((entry) => entry.startsWith("foreign.0:"))).toBe(true);
            expect(dirtiedBy(() => scene.markAllMaterialsAsDirty(flag), both)).toEqual(expected);
        }
    });

    it("marks the materials of two scenes that share a configuration, one walk per scene", () => {
        const { a, b } = buildScene();
        const { other, material: foreign } = otherScene("foreign");
        const shared = new ImageProcessingConfiguration();
        for (const material of [a, foreign, b]) {
            material.imageProcessingConfiguration = shared;
        }
        const both = [scene, other];
        const expected = dirtiedBy(() => [a, foreign, b].forEach((material) => (material as any)._markAllSubMeshesAsImageProcessingDirty()), both);
        expect(expected.some((entry) => entry.startsWith("foreign.0:"))).toBe(true);
        expect(expected.some((entry) => entry.startsWith("a1.0:"))).toBe(true);

        const oneWalk = vi.spyOn(Material.prototype, "_markAllSubMeshesAsDirtyInOneWalk");
        expect(dirtiedBy(() => (shared.exposure = 2), both)).toEqual(expected);
        expect(oneWalk.mock.calls.map((call) => [call[0], call[1].size])).toEqual([
            [scene, 2],
            [other, 1],
        ]);
    });

    it("marks every material observing the scene configuration in one walk per notification", () => {
        buildScene();
        const reference = () => {
            for (const material of scene.materials) {
                (material as any)._markAllSubMeshesAsImageProcessingDirty();
            }
        };
        const expected = dirtiedBy(reference);
        const walks = vi.spyOn(Material.prototype as any, "_markAllSubMeshesAsDirty");
        const oneWalk = vi.spyOn(Material.prototype, "_markAllSubMeshesAsDirtyInOneWalk");
        expect(dirtiedBy(() => (scene.imageProcessingConfiguration.exposure = 2))).toEqual(expected);
        expect(oneWalk).toHaveBeenCalledTimes(1);
        expect(walks).not.toHaveBeenCalled();

        // A direct notification has no id: each material marks itself, with the same result
        oneWalk.mockClear();
        expect(dirtiedBy(() => scene.imageProcessingConfiguration.onUpdateParameters.notifyObservers(scene.imageProcessingConfiguration))).toEqual(expected);
        expect(oneWalk).not.toHaveBeenCalled();
    });

    it("keeps a material with its own configuration apart from the scene configuration", () => {
        const { a, b } = buildScene();
        const configuration = new ImageProcessingConfiguration();
        b.imageProcessingConfiguration = configuration;

        const ownOnly = dirtiedBy(() => (configuration.contrast = 2));
        expect(ownOnly).toEqual(dirtiedBy(() => (b as any)._markAllSubMeshesAsImageProcessingDirty()));
        expect(ownOnly.length).toBeGreaterThan(0);
        expect(ownOnly.every((entry) => entry.startsWith("b1.") || entry.startsWith("passMulti."))).toBe(true);

        const sceneOnly = dirtiedBy(() => (scene.imageProcessingConfiguration.contrast = 2));
        expect(sceneOnly.some((entry) => entry.startsWith("b1."))).toBe(false);
        expect(sceneOnly.some((entry) => entry.startsWith("a1."))).toBe(true);

        // Detached from the scene configuration: no longer marked by it
        a.imageProcessingConfiguration = configuration;
        const afterMove = dirtiedBy(() => (scene.imageProcessingConfiguration.contrast = 3));
        expect(afterMove.some((entry) => entry.startsWith("a1."))).toBe(false);
    });

    it("marks every material again in a notification nested in another one, and leaves out the blocked ones", () => {
        const { a, c } = buildScene();
        const configuration = scene.imageProcessingConfiguration;
        const reference = dirtiedBy(() => {
            for (const material of scene.materials) {
                if (material !== c) {
                    (material as any)._markAllSubMeshesAsImageProcessingDirty();
                }
            }
        });
        c.blockDirtyMechanism = true;

        // An observer between the materials that changes the configuration again: every material is marked in the nested
        // notification, and the outer one goes on without error
        let nested = 0;
        configuration.onUpdateParameters.add(() => {
            if (nested++ === 0) {
                configuration.exposure = 3;
            }
        });
        const late = new StandardMaterial("late", scene);
        const lateMesh = box("late", late);
        prepare(lateMesh);
        const expected = [...reference, "late.0:_areImageProcessingDirty"].sort();
        expect(dirtiedBy(() => (configuration.exposure = 2))).toEqual(expected);
        expect(nested).toBe(2);
        expect(a._imageProcessingNotificationId).toBeGreaterThan(0);
        expect(configuration._notificationId).toBe(0);
    });
});
