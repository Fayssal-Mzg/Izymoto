// Lot M3a : détection du type réel d'un document d'après ses premiers octets (fonction pure).
import { describe, expect, it } from "vitest";
import { detectDocType, isDocContentType, isDocKind } from "@/lib/drivers/documents";

const bytes = (...b: number[]) => Uint8Array.from([...b, ...new Array(Math.max(0, 16 - b.length)).fill(0)]);
const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
const heic = (brand: string) => bytes(0, 0, 0, 0x18, ...ascii("ftyp"), ...ascii(brand));

describe("detectDocType", () => {
  it("JPEG : signature FF D8 FF acceptée, FF D8 seul refusé", () => {
    expect(detectDocType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(detectDocType(bytes(0xff, 0xd8, 0x00, 0xe0))).toBeNull();
  });
  it("PNG : signature complète acceptée, signature tronquée refusée", () => {
    expect(detectDocType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(detectDocType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0x0a))).toBeNull();
  });
  it("PDF : %PDF- accepté, %PDF sans tiret refusé", () => {
    expect(detectDocType(bytes(...ascii("%PDF-1.7")))).toBe("application/pdf");
    expect(detectDocType(bytes(...ascii("%PDF 1.7")))).toBeNull();
  });
  it("HEIC : ftyp + marque heic / heix / mif1 / msf1 acceptés, autre marque ou pas de ftyp refusés", () => {
    for (const brand of ["heic", "heix", "mif1", "msf1"]) expect(detectDocType(heic(brand)), brand).toBe("image/heic");
    expect(detectDocType(heic("mp42"))).toBeNull();
    expect(detectDocType(bytes(0, 0, 0, 0x18, ...ascii("moov"), ...ascii("heic")))).toBeNull();
  });
  it("HTML, exécutable, vide et trop court refusés", () => {
    expect(detectDocType(Uint8Array.from(ascii("<html><script>alert(1)</script>")))).toBeNull();
    expect(detectDocType(bytes(0x4d, 0x5a, 0x90, 0x00))).toBeNull();
    expect(detectDocType(new Uint8Array(0))).toBeNull();
    expect(detectDocType(Uint8Array.from([0xff, 0xd8]))).toBeNull();
    expect(detectDocType(Uint8Array.from(ascii("ftypheic")))).toBeNull();
  });
});

describe("listes blanches", () => {
  it("6 types de document et 4 formats seulement", () => {
    for (const k of ["identityCard", "drivingLicense", "vehicleRegistration", "insurance", "rib", "motoPhoto"]) expect(isDocKind(k)).toBe(true);
    for (const k of ["selfie", "", null, 3, "__proto__"]) expect(isDocKind(k)).toBe(false);
    for (const t of ["image/jpeg", "image/png", "image/heic", "application/pdf"]) expect(isDocContentType(t)).toBe(true);
    for (const t of ["text/html", "image/svg+xml", "image/gif", "toString", "constructor", undefined]) expect(isDocContentType(t)).toBe(false);
  });
});
