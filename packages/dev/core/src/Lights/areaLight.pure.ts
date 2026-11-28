/** This file must only contain pure code and pure imports */

import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Texture } from "core/Materials/Textures/texture.pure";
import { Constants } from "core/Engines/constants";
import { ShadowLight } from "core/Lights/shadowLight";
import { Matrix, Vector3 } from "core/Maths/math.vector.pure";
import { type Light } from "core/Lights/light";
import { type Effect } from "core/Materials/effect.pure";
import { DecodeLTCTextureDataAsync } from "core/Lights/LTC/ltcTextureTool";
import { type Scene } from "core/scene.pure";
import { Logger } from "core/Misc/logger";

function CreateSceneLTCTextures(scene: Scene): void {
    const useDelayedTextureLoading = scene.useDelayedTextureLoading;
    scene.useDelayedTextureLoading = false;

    const previousState = scene._blockEntityCollection;
    scene._blockEntityCollection = false;

    scene._ltcTextures = {
        LTC1: RawTexture.CreateRGBATexture(null, 64, 64, scene.getEngine(), false, false, Constants.TEXTURE_LINEAR_LINEAR, Constants.TEXTURETYPE_HALF_FLOAT, 0, false, true),
        LTC2: RawTexture.CreateRGBATexture(null, 64, 64, scene.getEngine(), false, false, Constants.TEXTURE_LINEAR_LINEAR, Constants.TEXTURETYPE_HALF_FLOAT, 0, false, true),
    };

    scene._blockEntityCollection = previousState;

    scene._ltcTextures.LTC1.wrapU = Texture.CLAMP_ADDRESSMODE;
    scene._ltcTextures.LTC1.wrapV = Texture.CLAMP_ADDRESSMODE;

    scene._ltcTextures.LTC2.wrapU = Texture.CLAMP_ADDRESSMODE;
    scene._ltcTextures.LTC2.wrapV = Texture.CLAMP_ADDRESSMODE;

    scene.useDelayedTextureLoading = useDelayedTextureLoading;

    DecodeLTCTextureDataAsync()
        // eslint-disable-next-line github/no-then
        .then((textureData) => {
            if (scene._ltcTextures) {
                const ltc1 = scene._ltcTextures?.LTC1 as RawTexture;
                ltc1.update(textureData[0]);

                const ltc2 = scene._ltcTextures?.LTC2 as RawTexture;
                ltc2.update(textureData[1]);

                scene.onDisposeObservable.addOnce(() => {
                    scene._ltcTextures?.LTC1.dispose();
                    scene._ltcTextures?.LTC2.dispose();
                });
            }
        })
        // eslint-disable-next-line github/no-then
        .catch((error) => {
            Logger.Error(`Area Light fail to get LTC textures data. Error: ${error}`);
        });
}

/**
 * Abstract Area Light class that servers as parent for all Area Lights implementations.
 * The light is emitted from the area in the -Z direction.
 */
export abstract class AreaLight extends ShadowLight {
    /**
     * Creates a area light object.
     * Documentation : https://doc.babylonjs.com/features/featuresDeepDive/lights/lights_introduction
     * @param name The friendly name of the light
     * @param position The position of the area light.
     * @param scene The scene the light belongs to
     * @param dontAddToScene True to not add the light to the scene
     */
    constructor(name: string, position: Vector3, scene?: Scene, dontAddToScene?: boolean) {
        super(name, scene, dontAddToScene);
        this.position = position;

        if (!this._scene._ltcTextures) {
            CreateSceneLTCTextures(this._scene);
        }
    }

    /** Cube visibility is rendered at the source center; attaching a generator is opt-in. */
    public override needCube(): boolean {
        return true;
    }

    public override getShadowDirection(faceIndex?: number): Vector3 {
        switch (faceIndex) {
            case 0: return new Vector3(1, 0, 0);
            case 1: return new Vector3(-1, 0, 0);
            case 2: return new Vector3(0, -1, 0);
            case 3: return new Vector3(0, 1, 0);
            case 4: return new Vector3(0, 0, 1);
            case 5: return new Vector3(0, 0, -1);
            default: return Vector3.Zero();
        }
    }

    protected _setDefaultShadowProjectionMatrix(matrix: Matrix): void {
        const engine = this._scene.getEngine();
        const camera = this._scene.activeCamera;
        const near = this.getDepthMinZ(camera), far = this.getDepthMaxZ(camera);
        const reverse = engine.useReverseDepthBuffer;
        Matrix.PerspectiveFovLHToRef(Math.PI / 2, 1, reverse ? far : near, reverse ? near : far, matrix, true, engine.isNDCHalfZRange, undefined, reverse);
    }

    public override transferTexturesToEffect(effect: Effect, lightIndex: string): Light {
        if (this._scene._ltcTextures) {
            effect.setTexture("areaLightsLTC1Sampler", this._scene._ltcTextures.LTC1);
            effect.setTexture("areaLightsLTC2Sampler", this._scene._ltcTextures.LTC2);
        }
        return this;
    }

    /**
     * Prepares the list of defines specific to the light type.
     * @param defines the list of defines
     * @param lightIndex defines the index of the light for the effect
     */
    public prepareLightSpecificDefines(defines: any, lightIndex: number): void {
        defines["AREALIGHT" + lightIndex] = true;
        defines["AREALIGHTUSED"] = true;
    }

    public override _isReady(): boolean {
        return !!this._scene._ltcTextures && this._scene._ltcTextures.LTC1.isReady() && this._scene._ltcTextures.LTC2.isReady();
    }
}
