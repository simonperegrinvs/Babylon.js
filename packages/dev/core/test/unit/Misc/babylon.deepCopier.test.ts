import { DeepCopier } from "core/Misc/deepCopier";
import { describe, expect, it } from "vitest";

/** The property names DeepCopy goes through: own names first, then each prototype level, each name at its first occurrence */
const referenceNames = (obj: any): string[] => {
    const names: string[] = [];
    do {
        for (const name of Object.getOwnPropertyNames(obj)) {
            if (names.indexOf(name) === -1) {
                names.push(name);
            }
        }
    } while ((obj = Object.getPrototypeOf(obj)));
    return names;
};

class Base {
    public baseField = 1;
    public shared = "base";
    public _hidden = 2;
    public baseObservable = { observers: [] };
    public get accessor() {
        return "base";
    }
    public set accessor(_value: string) {}
    public get baseAccessor() {
        return 3;
    }
    public set baseAccessor(_value: number) {}
    public method() {}
}

class Derived extends Base {
    public derivedField = 4;
    public override shared = "derived";
    public override get accessor() {
        return "derived";
    }
    public override set accessor(_value: string) {}
    public get derivedAccessor() {
        return 5;
    }
    public set derivedAccessor(_value: number) {}
}

/** Copies the source into an object that records the order of the assignments */
const copyOrder = (source: any, doNotCopyList?: string[], mustCopyList?: string[]) => {
    const order: string[] = [];
    const destination = new Proxy({} as any, {
        set(target, key, value) {
            order.push(String(key));
            target[key] = value;
            return true;
        },
    });
    DeepCopier.DeepCopy(source, destination, doNotCopyList, mustCopyList);
    return order;
};

describe("DeepCopier", () => {
    it("copies the properties in the order of their first occurrence over the prototype chain", () => {
        const source: any = new Derived();
        source.ownExtra = 6;
        const expected = referenceNames(source).filter(
            (name) => (name[0] !== "_" || name === "_hidden") && !name.endsWith("Observable") && name !== "skipped" && typeof source[name] !== "function"
        );
        expect(expected).toEqual(["baseField", "shared", "_hidden", "derivedField", "ownExtra", "accessor", "derivedAccessor", "baseAccessor"]);
        expect(copyOrder(source, ["skipped"], ["_hidden"])).toEqual(expected);
    });

    it("sees the names added to a prototype after a copy", () => {
        const source = new Derived();
        expect(copyOrder(source)).not.toContain("late");
        Object.defineProperty(Base.prototype, "late", { get: () => 7, set: () => {}, configurable: true });
        try {
            expect(copyOrder(source)).toEqual([...copyOrder(new Derived()).filter((name) => name !== "late"), "late"]);
        } finally {
            delete (Base.prototype as any).late;
        }
        expect(copyOrder(source)).not.toContain("late");
    });
});
