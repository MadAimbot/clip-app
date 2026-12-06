// Clips – Text-Renderer für den Videoschnitt.
// Zeichnet Namens-Pills, Kapitel-Kopfzeilen und Intro-Karten mit SF Pro (CoreText)
// als transparente PNGs. Aufruf: ein JSON-Auftrag über stdin, Antwort {"w":…, "h":…} über stdout.
//
// Wird von clips.py automatisch einmal kompiliert:  swiftc -O textrender.swift -o .build/textrender

import AppKit
import Foundation

struct Job: Decodable {
    let type: String          // pill | header | intro
    let out: String
    var name: String?
    var color: String?
    var fontSize: Double?
    var maxWidth: Double?
    var title: String?
    var subtitle: String?
    var line2: String?
    var line3: String?
    var width: Double?
    var height: Double?
}

func cg(_ hex: String, _ alpha: CGFloat = 1) -> CGColor {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    let v = UInt32(s, radix: 16) ?? 0xFFFFFF
    return CGColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                   blue: CGFloat(v & 0xFF) / 255, alpha: alpha)
}

func text(_ s: String, size: CGFloat, weight: NSFont.Weight, color: CGColor, tracking: CGFloat = 0) -> CTLine {
    let font = NSFont.systemFont(ofSize: size, weight: weight)   // SF Pro mit optischer Größe
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: NSColor(cgColor: color) ?? .white,
        .kern: tracking,
    ]
    return CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs))
}

func width(_ line: CTLine) -> CGFloat {
    CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
}

func truncated(_ s: String, size: CGFloat, weight: NSFont.Weight, color: CGColor, tracking: CGFloat, maxW: CGFloat) -> CTLine {
    var line = text(s, size: size, weight: weight, color: color, tracking: tracking)
    if width(line) <= maxW { return line }
    let token = text("…", size: size, weight: weight, color: color, tracking: tracking)
    line = CTLineCreateTruncatedLine(line, Double(maxW), .end, token) ?? line
    return line
}

func context(_ w: Int, _ h: Int) -> CGContext {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setShouldAntialias(true)
    ctx.setAllowsFontSmoothing(true)
    ctx.setShouldSmoothFonts(true)
    return ctx
}

func draw(_ line: CTLine, _ ctx: CGContext, x: CGFloat, baselineFromTop: CGFloat, height: CGFloat) {
    ctx.textPosition = CGPoint(x: x, y: height - baselineFromTop)
    CTLineDraw(line, ctx)
}

func save(_ ctx: CGContext, _ path: String) throws {
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    guard let data = rep.representation(using: .png, properties: [:]) else { throw NSError(domain: "png", code: 1) }
    try data.write(to: URL(fileURLWithPath: path))
}

func even(_ v: CGFloat) -> Int { let i = Int(v.rounded(.up)); return i + (i % 2) }

// Abgerundete Pill: dunkles Milchglas, Farbpunkt, Name in SF Pro Semibold
func pill(_ j: Job) throws -> (Int, Int) {
    let fs = CGFloat(j.fontSize ?? 32)
    let h = even(fs * 1.85)
    let dot = fs * 0.62
    let padL = CGFloat(h) * 0.36, gap = fs * 0.36, padR = CGFloat(h) * 0.48
    let maxW = CGFloat(j.maxWidth ?? 600)
    let maxText = maxW - padL - dot - gap - padR
    let line = truncated(j.name ?? "", size: fs, weight: .semibold, color: cg("#FFFFFF"), tracking: -fs * 0.01, maxW: maxText)
    let w = even(min(maxW, padL + dot + gap + width(line) + padR))
    let ctx = context(w, h)
    let r = CGFloat(h) / 2
    let rect = CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h))
    ctx.addPath(CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.setFillColor(cg("#1C1C1E", 0.74))
    ctx.fillPath()
    // feine Lichtkante oben
    ctx.addPath(CGPath(roundedRect: rect.insetBy(dx: 0.75, dy: 0.75), cornerWidth: r - 0.75, cornerHeight: r - 0.75, transform: nil))
    ctx.setStrokeColor(cg("#FFFFFF", 0.12))
    ctx.setLineWidth(1.5)
    ctx.strokePath()
    ctx.setFillColor(cg(j.color ?? "#FFD60A"))
    ctx.fillEllipse(in: CGRect(x: padL, y: (CGFloat(h) - dot) / 2, width: dot, height: dot))
    var ascent: CGFloat = 0, descent: CGFloat = 0
    CTLineGetTypographicBounds(line, &ascent, &descent, nil)
    ctx.textPosition = CGPoint(x: padL + dot + gap, y: (CGFloat(h) - (ascent - descent)) / 2)
    CTLineDraw(line, ctx)
    try save(ctx, j.out)
    return (w, h)
}

// Kapitel-Kopfzeile: großer Titel (negatives Tracking) + gelbe Unterzeile
func header(_ j: Job) throws -> (Int, Int) {
    let w = Int(j.width ?? 1080), h = Int(j.height ?? 240)
    let ctx = context(w, h)
    let t = text(j.title ?? "", size: 76, weight: .bold, color: cg("#FFFFFF"), tracking: -76 * 0.022)
    let s = text(j.subtitle ?? "", size: 34, weight: .semibold, color: cg("#FFD60A"), tracking: -0.2)
    draw(t, ctx, x: 60, baselineFromTop: 160, height: CGFloat(h))
    draw(s, ctx, x: 62, baselineFromTop: 214, height: CGFloat(h))
    try save(ctx, j.out)
    return (w, h)
}

// Intro-Karte: zentriert, Raumname groß, Datum grau, Info gelb
func intro(_ j: Job) throws -> (Int, Int) {
    let w = Int(j.width ?? 1080), h = Int(j.height ?? 1920)
    let ctx = context(w, h)
    let lines: [(CTLine, CGFloat)] = [
        (text(j.title ?? "", size: 92, weight: .bold, color: cg("#FFFFFF"), tracking: -92 * 0.025), 900),
        (text(j.line2 ?? "", size: 42, weight: .regular, color: cg("#8E8E93"), tracking: -0.3), 972),
        (text(j.line3 ?? "", size: 36, weight: .semibold, color: cg("#FFD60A"), tracking: -0.2), 1036),
    ]
    for (line, base) in lines {
        draw(line, ctx, x: (CGFloat(w) - width(line)) / 2, baselineFromTop: base, height: CGFloat(h))
    }
    try save(ctx, j.out)
    return (w, h)
}

do {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let job = try JSONDecoder().decode(Job.self, from: input)
    let size: (Int, Int)
    switch job.type {
    case "pill": size = try pill(job)
    case "header": size = try header(job)
    case "intro": size = try intro(job)
    default: throw NSError(domain: "type", code: 2)
    }
    print("{\"w\":\(size.0),\"h\":\(size.1)}")
} catch {
    FileHandle.standardError.write("textrender: \(error)\n".data(using: .utf8)!)
    exit(1)
}
