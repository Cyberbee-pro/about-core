import { parseAndValidateThreeDModel } from "@/utils/threeDModel";

describe("parseAndValidateThreeDModel", () => {
  it("treats undefined, empty string, and whitespace-only strings as not provided", () => {
    expect(parseAndValidateThreeDModel(undefined)).toEqual({ value: undefined });
    expect(parseAndValidateThreeDModel("")).toEqual({ value: undefined });
    expect(parseAndValidateThreeDModel("   \t\n  ")).toEqual({ value: undefined });
  });

  it("rejects null and JSON 'null' with unified message", () => {
    expect(parseAndValidateThreeDModel(null)).toEqual({
      error: "threeDModel must be an object (cannot be null)",
    });
    expect(parseAndValidateThreeDModel("null")).toEqual({
      error: "threeDModel must be an object (cannot be null)",
    });
    expect(parseAndValidateThreeDModel("  null  ")).toEqual({
      error: "threeDModel must be an object (cannot be null)",
    });
  });

  it("rejects invalid JSON strings", () => {
    expect(parseAndValidateThreeDModel("{bad json")).toEqual({
      error: "Invalid JSON format for threeDModel",
    });
  });

  it("rejects arrays and primitive values", () => {
    expect(parseAndValidateThreeDModel([])).toEqual({
      error: "threeDModel must be an object",
    });
    expect(parseAndValidateThreeDModel("[]")).toEqual({
      error: "threeDModel must be an object",
    });
    expect(parseAndValidateThreeDModel(123)).toEqual({
      error: "threeDModel must be an object",
    });
    expect(parseAndValidateThreeDModel("true")).toEqual({
      error: "threeDModel must be an object",
    });
  });

  it("validates initialRotation as an array of 3 finite numbers", () => {
    expect(parseAndValidateThreeDModel({ initialRotation: [1, 2] })).toEqual({
      error: "threeDModel.initialRotation must be an array of 3 finite numbers",
    });
    expect(parseAndValidateThreeDModel({ initialRotation: [1, "2", 3] })).toEqual({
      error: "threeDModel.initialRotation must be an array of 3 finite numbers",
    });
    expect(parseAndValidateThreeDModel({ initialRotation: [0, NaN, 0] })).toEqual({
      error: "threeDModel.initialRotation must be an array of 3 finite numbers",
    });
    expect(parseAndValidateThreeDModel({ initialRotation: [0, Infinity, 0] })).toEqual({
      error: "threeDModel.initialRotation must be an array of 3 finite numbers",
    });
  });

  it("validates enableExplodedView boolean and string values", () => {
    expect(parseAndValidateThreeDModel({ enableExplodedView: "maybe" })).toEqual({
      error: "threeDModel.enableExplodedView must be a boolean (true or false)",
    });
    expect(parseAndValidateThreeDModel({ enableExplodedView: 1 })).toEqual({
      error: "threeDModel.enableExplodedView must be a boolean (true or false)",
    });
    expect(parseAndValidateThreeDModel({ enableExplodedView: "false" })).toEqual({
      value: { enableExplodedView: false },
    });
    expect(parseAndValidateThreeDModel({ enableExplodedView: "true" })).toEqual({
      value: { enableExplodedView: true },
    });
  });

  it("parses valid JSON strings and objects cleanly", () => {
    const result = parseAndValidateThreeDModel(
      JSON.stringify({
        fileUrl: "https://res.cloudinary.com/demo/raw/upload/v1/model.glb",
        initialRotation: [0.25, 1.5, -0.5],
        enableExplodedView: "true",
      })
    );
    expect(result).toEqual({
      value: {
        fileUrl: "https://res.cloudinary.com/demo/raw/upload/v1/model.glb",
        initialRotation: [0.25, 1.5, -0.5],
        enableExplodedView: true,
      },
    });
  });

  it("rejects invalid fileUrl and normalizes blank fileUrl to null", () => {
    expect(parseAndValidateThreeDModel({ fileUrl: "javascript:alert(1)" })).toEqual({
      error: "threeDModel.fileUrl must be a valid http or https URL",
    });
    expect(parseAndValidateThreeDModel({ fileUrl: "" })).toEqual({
      value: { fileUrl: null },
    });
  });
});
