/** Types of `lanes.js`, which the server loads for its side effect, as the page does. */
export {};
type Lane = { kind: "picture"; mimeType: string } | { kind: "text"; text: string } | { kind: "file" };
declare global {
  var axrLanes: {
    limits: { pictures: number; pictureChars: number; texts: number; textBytes: number; fileBytes: number };
    refusals: { pictures: string; pictureSize: string; texts: string; files: string };
    pictureType(bytes: Uint8Array): string | undefined;
    lane(bytes: Uint8Array): Lane;
  };
}
