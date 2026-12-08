// look-helper — native half of dsh-cua-look: draws only. The floating progress card, the edge glow, the
// start toast, DSH folding into the card and back, and keycaps. It sends no input, takes no screenshots and
// reads no accessibility trees, so it needs no system permission.
//
// One JSON request per line on stdin: {"id": 1, "method": "mini", "params": {...}}; one JSON reply per line on
// stdout: {"id": 1, "ok": true, "result": {...}} or {"id": 1, "ok": false, "error": {...}}. Unsolicited events
// have no id: {"event": "panel", "action": "stop"}. Coordinates are global display points, origin top-left.
import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

// MARK: - Errors and JSON

struct HelperError: Error {
    let code: String
    let message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
}

typealias JSON = [String: Any]

let outputLock = NSLock()
func send(_ object: JSON) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: []) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    outputLock.unlock()
}

func num(_ value: Any?) -> Double? {
    if let n = value as? NSNumber { return n.doubleValue }
    if let s = value as? String { return Double(s) }
    return nil
}
func int(_ value: Any?) -> Int? { num(value).map { Int($0) } }
func str(_ value: Any?) -> String? { value as? String }
func bool(_ value: Any?) -> Bool { (value as? Bool) ?? ((value as? NSNumber)?.boolValue ?? false) }

func rectJSON(_ r: CGRect) -> JSON { ["x": r.origin.x, "y": r.origin.y, "width": r.size.width, "height": r.size.height] }
func rectFrom(_ value: Any?) -> CGRect? {
    guard let d = value as? JSON, let x = num(d["x"]), let y = num(d["y"]), let w = num(d["width"]), let h = num(d["height"]) else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}
func pointFrom(_ params: JSON, _ xKey: String = "x", _ yKey: String = "y") throws -> CGPoint {
    guard let x = num(params[xKey]), let y = num(params[yKey]) else { throw HelperError("BAD_ARGS", "missing \(xKey)/\(yKey)") }
    return CGPoint(x: x, y: y)
}

/// Run async work from the serial request queue and wait for it. ScreenCaptureKit completes on its own queues,
/// so blocking the (non-main) request queue here cannot deadlock.
func blocking<T>(_ op: @escaping () async throws -> T) throws -> T {
    let sem = DispatchSemaphore(value: 0)
    var result: Result<T, Error>!
    Task.detached {
        do { result = .success(try await op()) } catch { result = .failure(error) }
        sem.signal()
    }
    sem.wait()
    return try result.get()
}

func onMain<T>(_ op: () throws -> T) rethrows -> T {
    if Thread.isMainThread { return try op() }
    return try DispatchQueue.main.sync(execute: op)
}


// MARK: - Applications

/// Marker on synthetic key events (none are sent here; the keycast ignores events carrying it).
let syntheticMarker: Int64 = 0x4453_4843

func windowsFor(pid: pid_t?) -> [JSON] {
    guard let info = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [JSON] else { return [] }
    var out: [JSON] = []
    for w in info {
        guard let owner = int(w[kCGWindowOwnerPID as String]), (pid == nil || owner == Int(pid!)),
              int(w[kCGWindowLayer as String]) == 0,
              let id = int(w[kCGWindowNumber as String]),
              let boundsDict = w[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: boundsDict as CFDictionary),
              bounds.width >= 40, bounds.height >= 40 else { continue }
        let alpha = num(w[kCGWindowAlpha as String]) ?? 1
        if alpha <= 0 { continue }
        out.append([
            "id": id, "pid": owner, "title": (w[kCGWindowName as String] as? String) ?? "",
            "owner": (w[kCGWindowOwnerName as String] as? String) ?? "",
            "frame": rectJSON(bounds), "onScreen": bool(w[kCGWindowIsOnscreen as String]),
        ])
    }
    // CGWindowList returns front-to-back; keep on-screen windows first in that order.
    return out.filter { bool($0["onScreen"]) } + out.filter { !bool($0["onScreen"]) }
}

func appJSON(_ app: NSRunningApplication) -> JSON {
    var d: JSON = ["name": app.localizedName ?? "", "pid": Int(app.processIdentifier), "active": app.isActive, "hidden": app.isHidden, "running": true]
    if let b = app.bundleIdentifier { d["bundleId"] = b }
    if let u = app.bundleURL { d["path"] = u.path }
    return d
}

func frontmost() -> JSON {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return appJSON(app)
}

// MARK: - Live view: visual language
//
// Everything the user sees while the agent works: a breathing edge glow, the DSH window morphing into a
// floating chat card, a start toast, an arrow cursor with a name tag, control highlights and an
// "observe" sweep. All windows are click-through except the card, and hidden from screen capture so the
// agent never sees its own windows.

/// CU_HELPER_CAPTURABLE=1 lets screenshots include the helper's own windows (for checking the design).
let helperSharing: NSWindow.SharingType = ProcessInfo.processInfo.environment["CU_HELPER_CAPTURABLE"] == "1" ? .readOnly : .none
let brand = NSColor(srgbRed: 0.302, green: 0.420, blue: 0.996, alpha: 1)        // accent blue #4D6BFE
let brandViolet = NSColor(srgbRed: 0.545, green: 0.420, blue: 1.0, alpha: 1)
let amber = NSColor(srgbRed: 1.0, green: 0.62, blue: 0.2, alpha: 1)
let smooth = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)          // fast out, gentle settle
let glide = CAMediaTimingFunction(controlPoints: 0.45, 0.0, 0.2, 1.0)

var primaryHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }
/// CG global (top-left origin) → AppKit global (bottom-left origin of the primary screen).
func toAppKit(_ p: CGPoint) -> NSPoint { NSPoint(x: p.x, y: primaryHeight - p.y) }
func toAppKit(_ r: CGRect) -> NSRect { NSRect(x: r.minX, y: primaryHeight - r.maxY, width: r.width, height: r.height) }

func overlayWindow(_ frame: NSRect, level: NSWindow.Level, interactive: Bool = false) -> NSWindow {
    let w = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
    w.isOpaque = false
    w.backgroundColor = .clear
    w.level = level
    w.ignoresMouseEvents = !interactive
    w.hasShadow = false
    w.sharingType = helperSharing
    w.isReleasedWhenClosed = false
    w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    let v = NSView(frame: NSRect(origin: .zero, size: frame.size))
    v.wantsLayer = true
    w.contentView = v
    return w
}

let glowLevel = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue - 1)
let effectLevel = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue)
let cursorLevel = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)

func fade(_ w: NSWindow, to alpha: CGFloat, _ duration: TimeInterval, then: (() -> Void)? = nil) {
    NSAnimationContext.runAnimationGroup({ ctx in
        ctx.duration = duration
        ctx.timingFunction = smooth
        w.animator().alphaValue = alpha
    }, completionHandler: then)
}

// MARK: Edge glow

final class GlowController {
    var windows: [NSWindow] = []
    var level = 0

    func set(_ newLevel: Int) {
        guard newLevel != level else { return }
        level = newLevel
        if newLevel == 0 {
            let old = windows
            windows = []
            for w in old { fade(w, to: 0, 0.45) { w.orderOut(nil) } }
            return
        }
        if windows.isEmpty { build() }
        for w in windows {
            paint(w, strong: newLevel >= 2)
            if !w.isVisible { w.alphaValue = 0; w.orderFrontRegardless() }
            fade(w, to: 1, 0.6)
        }
    }

    func build() {
        for screen in NSScreen.screens {
            let w = overlayWindow(screen.frame, level: glowLevel)
            windows.append(w)
        }
    }

    func paint(_ w: NSWindow, strong: Bool) {
        guard let root = w.contentView?.layer else { return }
        root.sublayers?.forEach { $0.removeFromSuperlayer() }
        let size = w.frame.size
        let container = CALayer()
        container.frame = CGRect(origin: .zero, size: size)
        let t: CGFloat = strong ? 160 : 84
        let alpha: CGFloat = strong ? 0.85 : 0.40
        // Each edge: a gradient from the brand colour at the bezel to clear, blending blue into violet.
        let edges: [(CGRect, CGPoint, CGPoint, NSColor)] = [
            (CGRect(x: 0, y: 0, width: size.width, height: t * 1.25), CGPoint(x: 0.5, y: 0), CGPoint(x: 0.5, y: 1), brand),       // bottom
            (CGRect(x: 0, y: size.height - t, width: size.width, height: t), CGPoint(x: 0.5, y: 1), CGPoint(x: 0.5, y: 0), brandViolet), // top
            (CGRect(x: 0, y: 0, width: t, height: size.height), CGPoint(x: 0, y: 0.5), CGPoint(x: 1, y: 0.5), brand),             // left
            (CGRect(x: size.width - t, y: 0, width: t, height: size.height), CGPoint(x: 1, y: 0.5), CGPoint(x: 0, y: 0.5), brandViolet), // right
        ]
        for (frame, start, end, color) in edges {
            let g = CAGradientLayer()
            g.frame = frame
            g.startPoint = start
            g.endPoint = end
            g.colors = [color.withAlphaComponent(alpha).cgColor, color.withAlphaComponent(alpha * 0.38).cgColor,
                        color.withAlphaComponent(alpha * 0.08).cgColor, NSColor.clear.cgColor]
            g.locations = [0, 0.28, 0.62, 1]
            container.addSublayer(g)
        }
        // A crisp hairline at the bezel, like light catching an edge.
        let line = CAShapeLayer()
        line.path = CGPath(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 1, dy: 1), cornerWidth: 10, cornerHeight: 10, transform: nil)
        line.fillColor = NSColor.clear.cgColor
        line.strokeColor = brand.withAlphaComponent(strong ? 0.85 : 0.5).cgColor
        line.lineWidth = strong ? 3.5 : 1.5
        container.addSublayer(line)
        root.addSublayer(container)
        let breathe = CABasicAnimation(keyPath: "opacity")
        breathe.fromValue = strong ? 0.78 : 0.62
        breathe.toValue = 1
        breathe.duration = strong ? 1.6 : 2.4
        breathe.autoreverses = true
        breathe.repeatCount = .infinity
        breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        container.add(breathe, forKey: "breathe")
    }
}

let glow = GlowController()

// MARK: Start toast

func showToast(_ text: String, flyTo target: NSRect?) {
    guard let screen = NSScreen.main else { return }
    let font = NSFont.systemFont(ofSize: 15, weight: .semibold)
    let textSize = (text as NSString).size(withAttributes: [.font: font])
    let size = NSSize(width: textSize.width + 58, height: 42)
    let frame = NSRect(x: screen.frame.midX - size.width / 2, y: screen.frame.midY - size.height / 2 + 40, width: size.width, height: size.height)
    let w = overlayWindow(frame, level: cursorLevel)
    w.hasShadow = true
    guard let root = w.contentView?.layer else { return }
    let pill = CALayer()
    pill.frame = CGRect(origin: .zero, size: size)
    pill.cornerRadius = size.height / 2
    pill.backgroundColor = NSColor(srgbRed: 0.985, green: 0.985, blue: 1.0, alpha: 0.97).cgColor
    pill.borderColor = brand.withAlphaComponent(0.35).cgColor
    pill.borderWidth = 1
    root.addSublayer(pill)
    let dot = CALayer()
    dot.frame = CGRect(x: 20, y: size.height / 2 - 5, width: 10, height: 10)
    dot.cornerRadius = 5
    dot.backgroundColor = brand.cgColor
    let pulse = CABasicAnimation(keyPath: "opacity")
    pulse.fromValue = 0.35; pulse.toValue = 1; pulse.duration = 0.7; pulse.autoreverses = true; pulse.repeatCount = .infinity
    dot.add(pulse, forKey: "pulse")
    root.addSublayer(dot)
    let label = NSTextField(labelWithString: text)
    label.font = font
    label.textColor = NSColor(srgbRed: 0.12, green: 0.14, blue: 0.20, alpha: 1)
    label.frame = NSRect(x: 38, y: (size.height - textSize.height) / 2 - 1, width: textSize.width + 4, height: textSize.height + 2)
    w.contentView?.addSubview(label)

    root.anchorPoint = CGPoint(x: 0.5, y: 0.5)
    root.position = CGPoint(x: size.width / 2, y: size.height / 2)
    w.alphaValue = 0
    w.orderFrontRegardless()
    let pop = CASpringAnimation(keyPath: "transform.scale")
    pop.fromValue = 0.82; pop.toValue = 1; pop.damping = 14; pop.stiffness = 220; pop.mass = 1
    pop.duration = pop.settlingDuration
    root.add(pop, forKey: "pop")
    fade(w, to: 1, 0.25)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.5
            ctx.timingFunction = glide
            if let t = target {
                // Fly into the card's status bar and dissolve there.
                w.animator().setFrame(NSRect(x: t.minX + 12, y: t.minY + 6, width: size.width * 0.6, height: size.height * 0.6), display: true)
            }
            w.animator().alphaValue = 0
        }, completionHandler: { w.orderOut(nil) })
    }
}

// MARK: DSH ⇄ card morph

/// Snapshot of the DSH window used to animate it into the card and back.
final class Morph {
    var image: CGImage?
    var hostFrame: NSRect = .zero

    func capture(bundleId: String) -> NSRect? {
        let pids = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).map { $0.processIdentifier }
        let candidates = pids.flatMap { windowsFor(pid: $0) }.filter { bool($0["onScreen"]) }
        guard let best = candidates.max(by: { area($0) < area($1) }), let id = int(best["id"]),
              let cg = rectFrom(best["frame"]) else { return nil }
        hostFrame = toAppKit(cg)
        image = try? blocking {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let window = content.windows.first(where: { Int($0.windowID) == id }) else { return nil as CGImage? }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let config = SCStreamConfiguration()
            config.width = Int(cg.width * CGFloat(filter.pointPixelScale))
            config.height = Int(cg.height * CGFloat(filter.pointPixelScale))
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        return hostFrame
    }

    func area(_ w: JSON) -> CGFloat { let r = rectFrom(w["frame"]) ?? .zero; return r.width * r.height }

    /// Animate the snapshot from one frame to another; the window is removed when done.
    func fly(from: NSRect, to: NSRect, startAlpha: CGFloat, endAlpha: CGFloat, duration: TimeInterval, done: @escaping () -> Void) {
        guard let image else { done(); return }
        let w = overlayWindow(from, level: .floating)
        w.hasShadow = true
        guard let layer = w.contentView?.layer else { done(); return }
        layer.contents = image
        layer.contentsGravity = .resize
        layer.cornerRadius = 12
        layer.masksToBounds = true
        w.alphaValue = startAlpha
        w.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = duration
            ctx.timingFunction = glide
            w.animator().setFrame(to, display: true)
            w.animator().alphaValue = endAlpha
        }, completionHandler: {
            w.orderOut(nil)
            done()
        })
    }
}

let morph = Morph()

// MARK: Card (floating mini chat)

final class MiniPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

func text(_ s: String, _ size: CGFloat, _ weight: NSFont.Weight = .regular, _ color: NSColor = .white, lines: Int = 1) -> NSTextField {
    let l = lines == 1 ? NSTextField(labelWithString: s) : NSTextField(wrappingLabelWithString: s)
    l.font = NSFont.systemFont(ofSize: size, weight: weight)
    l.textColor = color
    l.maximumNumberOfLines = lines
    l.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
    l.isSelectable = false
    l.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return l
}

func iconButton(_ symbol: String, _ tip: String, _ target: AnyObject, _ action: Selector, size: CGFloat = 13, tint: NSColor = NSColor.white.withAlphaComponent(0.62)) -> NSButton {
    let b = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: tip) ?? NSImage(), target: target, action: action)
    b.isBordered = false
    b.toolTip = tip
    b.contentTintColor = tint
    b.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: size, weight: .semibold)
    b.setContentHuggingPriority(.required, for: .horizontal)
    return b
}

/// A text label whose glyphs carry a moving highlight (the "working on it" shimmer).
final class ShimmerLabel: NSTextField {
    func startShimmer() {
        wantsLayer = true
        guard let layer else { return }
        let mask = CAGradientLayer()
        mask.frame = layer.bounds.insetBy(dx: -40, dy: 0)
        mask.startPoint = CGPoint(x: 0, y: 0.5)
        mask.endPoint = CGPoint(x: 1, y: 0.5)
        mask.colors = [NSColor(white: 1, alpha: 0.45).cgColor, NSColor.white.cgColor, NSColor(white: 1, alpha: 0.45).cgColor]
        mask.locations = [0, 0.1, 0.2]
        layer.mask = mask
        let a = CABasicAnimation(keyPath: "locations")
        a.fromValue = [-0.2, -0.1, 0.0]
        a.toValue = [1.0, 1.1, 1.2]
        a.duration = 1.5
        a.repeatCount = .infinity
        mask.add(a, forKey: "shimmer")
    }
    override func layout() { super.layout(); layer?.mask?.frame = bounds.insetBy(dx: -40, dy: 0) }
}

final class CardController: NSObject {
    let width: CGFloat = 396
    let panel: MiniPanel
    let root = NSView()
    let appIcon = NSImageView()
    let title = text("DeepSeek", 13, .semibold, NSColor.white.withAlphaComponent(0.92))
    let reply = text("", 12.5, .regular, NSColor.white.withAlphaComponent(0.82), lines: 9)
    let steps = NSStackView()
    let composerBox = NSView()
    let input = NSTextField()
    let statusDot = NSView()
    let statusText = text("", 12, .medium, NSColor.white.withAlphaComponent(0.86))
    let currentText = text("", 12, .regular, NSColor.white.withAlphaComponent(0.5))
    let stopButton = NSButton(title: "", target: nil, action: nil)
    let openButton = NSButton(title: "", target: nil, action: nil)
    // Takeover: the user does a step themselves (a password, a code, a CAPTCHA) and says when it's done.
    let takeoverBox = NSView()
    let takeoverTitle = text("", 13, .semibold, amber)
    let takeoverText = text("", 12.5, .regular, NSColor.white.withAlphaComponent(0.88), lines: 6)
    let takeoverDone = NSButton(title: "", target: nil, action: nil)
    let takeoverCancel = NSButton(title: "", target: nil, action: nil)
    let takeoverMiddle = NSButton(title: "", target: nil, action: nil)
    lazy var collapseButton = iconButton("chevron.down", "Collapse", self, #selector(toggleCollapse))
    lazy var expandButton = iconButton("arrow.up.left.and.arrow.down.right", "Open DeepSeek Harness", self, #selector(expand))
    lazy var sendButton = iconButton("arrow.up.circle.fill", "Send", self, #selector(sendText), size: 19, tint: brand)
    var body = NSStackView()
    var collapsed = false
    var corner = "top-right"
    var placed = false
    var lastSteps = ""
    var lastReply = ""
    var state = "running"

    override init() {
        panel = MiniPanel(contentRect: NSRect(x: 0, y: 0, width: 384, height: 300),
                          styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.sharingType = helperSharing
        panel.appearance = NSAppearance(named: .darkAqua)
        build()
    }

    func build() {
        let blur = NSVisualEffectView()
        blur.material = .hudWindow
        blur.blendingMode = .behindWindow
        blur.state = .active
        blur.wantsLayer = true
        blur.layer?.cornerRadius = 16
        blur.layer?.masksToBounds = true
        let tint = NSView()
        tint.wantsLayer = true
        tint.layer?.backgroundColor = NSColor(srgbRed: 0.075, green: 0.08, blue: 0.095, alpha: 0.9).cgColor
        tint.layer?.cornerRadius = 16
        tint.layer?.borderWidth = 1
        tint.layer?.borderColor = NSColor.white.withAlphaComponent(0.10).cgColor
        for v in [tint] { v.translatesAutoresizingMaskIntoConstraints = false; blur.addSubview(v) }

        // Header: app icon, title, collapse, expand.
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.deepseek.dsh") {
            appIcon.image = NSWorkspace.shared.icon(forFile: url.path)
        } else {
            appIcon.image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: nil)
        }
        appIcon.imageScaling = .scaleProportionallyUpOrDown
        let header = NSStackView(views: [appIcon, title, NSView(),
            collapseButton, expandButton])
        header.orientation = .horizontal
        header.alignment = .centerY
        header.spacing = 9
        header.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 10, right: 12)

        // Body: the reply as a chat message, then the step timeline.
        steps.orientation = .vertical
        steps.alignment = .leading
        steps.spacing = 6
        steps.wantsLayer = true
        reply.wantsLayer = true
        reply.isSelectable = true

        // Composer, styled like DSH's own input.
        composerBox.wantsLayer = true
        composerBox.layer?.cornerRadius = 11
        composerBox.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.06).cgColor
        composerBox.layer?.borderWidth = 1
        composerBox.layer?.borderColor = NSColor.white.withAlphaComponent(0.10).cgColor
        input.isBordered = false
        input.drawsBackground = false
        input.focusRingType = .none
        input.font = NSFont.systemFont(ofSize: 12.5)
        input.textColor = .white
        input.target = self
        input.action = #selector(sendText)
        input.cell?.isScrollable = true
        input.cell?.wraps = false
        let composer = NSStackView(views: [input, sendButton])
        composer.orientation = .horizontal
        composer.alignment = .centerY
        composer.edgeInsets = NSEdgeInsets(top: 7, left: 11, bottom: 7, right: 6)
        composer.translatesAutoresizingMaskIntoConstraints = false
        composerBox.addSubview(composer)
        NSLayoutConstraint.activate([
            composer.leadingAnchor.constraint(equalTo: composerBox.leadingAnchor),
            composer.trailingAnchor.constraint(equalTo: composerBox.trailingAnchor),
            composer.topAnchor.constraint(equalTo: composerBox.topAnchor),
            composer.bottomAnchor.constraint(equalTo: composerBox.bottomAnchor),
        ])

        body = NSStackView(views: [reply, steps, composerBox])
        body.orientation = .vertical
        body.alignment = .leading
        body.spacing = 12
        body.edgeInsets = NSEdgeInsets(top: 4, left: 14, bottom: 12, right: 14)

        // Footer status bar: "● DeepSeek is using your computer   Stop".
        statusDot.wantsLayer = true
        statusDot.layer?.cornerRadius = 4
        statusDot.layer?.backgroundColor = brand.cgColor
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 0.35; pulse.toValue = 1; pulse.duration = 0.8; pulse.autoreverses = true; pulse.repeatCount = .infinity
        statusDot.layer?.add(pulse, forKey: "pulse")
        for b in [stopButton, openButton] {
            b.bezelStyle = .rounded
            b.isBordered = false
            b.wantsLayer = true
            b.layer?.cornerRadius = 6
            b.font = NSFont.systemFont(ofSize: 12, weight: .medium)
            b.contentTintColor = .white
            b.setContentHuggingPriority(.required, for: .horizontal)
        }
        stopButton.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.12).cgColor
        stopButton.target = self; stopButton.action = #selector(stop)
        openButton.layer?.backgroundColor = amber.withAlphaComponent(0.85).cgColor
        openButton.target = self; openButton.action = #selector(expand)
        openButton.isHidden = true
        let statusTexts = NSStackView(views: [statusText, currentText])
        statusTexts.orientation = .horizontal
        statusTexts.spacing = 6
        let footer = NSStackView(views: [statusDot, statusTexts, NSView(), openButton, stopButton])
        footer.orientation = .horizontal
        footer.alignment = .centerY
        footer.spacing = 8
        footer.edgeInsets = NSEdgeInsets(top: 9, left: 14, bottom: 9, right: 10)
        footer.wantsLayer = true
        footer.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.04).cgColor

        let divider = NSBox(); divider.boxType = .custom; divider.borderWidth = 0; divider.fillColor = NSColor.white.withAlphaComponent(0.08)
        // Takeover panel, between the body and the footer.
        takeoverBox.wantsLayer = true
        takeoverBox.layer?.backgroundColor = amber.withAlphaComponent(0.10).cgColor
        takeoverBox.layer?.borderColor = amber.withAlphaComponent(0.55).cgColor
        takeoverBox.layer?.borderWidth = 1
        takeoverBox.layer?.cornerRadius = 10
        for (b, action, primary) in [(takeoverDone, #selector(takeoverFinished), true), (takeoverMiddle, #selector(takeoverMiddlePicked), false), (takeoverCancel, #selector(takeoverCancelled), false)] {
            b.target = self
            b.action = action
            b.isBordered = false
            b.wantsLayer = true
            b.layer?.cornerRadius = 7
            b.layer?.backgroundColor = (primary ? amber : NSColor.white.withAlphaComponent(0.12)).cgColor
            b.contentTintColor = primary ? .black : .white
            b.font = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
            b.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([b.heightAnchor.constraint(equalToConstant: 28), b.widthAnchor.constraint(greaterThanOrEqualToConstant: 72)])
        }
        takeoverMiddle.isHidden = true
        takeoverText.maximumNumberOfLines = 12
        let takeoverButtons = NSStackView(views: [NSView(), takeoverCancel, takeoverMiddle, takeoverDone])
        takeoverButtons.orientation = .horizontal
        takeoverButtons.spacing = 8
        let takeoverStack = NSStackView(views: [takeoverTitle, takeoverText, takeoverButtons])
        takeoverStack.orientation = .vertical
        takeoverStack.alignment = .leading
        takeoverStack.spacing = 8
        takeoverStack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        takeoverStack.translatesAutoresizingMaskIntoConstraints = false
        takeoverBox.addSubview(takeoverStack)
        NSLayoutConstraint.activate([
            takeoverStack.leadingAnchor.constraint(equalTo: takeoverBox.leadingAnchor), takeoverStack.trailingAnchor.constraint(equalTo: takeoverBox.trailingAnchor),
            takeoverStack.topAnchor.constraint(equalTo: takeoverBox.topAnchor), takeoverStack.bottomAnchor.constraint(equalTo: takeoverBox.bottomAnchor),
            takeoverButtons.widthAnchor.constraint(equalTo: takeoverStack.widthAnchor, constant: -24),
            takeoverText.widthAnchor.constraint(equalTo: takeoverStack.widthAnchor, constant: -24),
        ])
        takeoverBox.isHidden = true
        let takeoverWrap = NSStackView(views: [takeoverBox])
        takeoverWrap.edgeInsets = NSEdgeInsets(top: 0, left: 14, bottom: 12, right: 14)
        takeoverWrap.translatesAutoresizingMaskIntoConstraints = false
        takeoverBox.translatesAutoresizingMaskIntoConstraints = false
        takeoverBox.widthAnchor.constraint(equalTo: takeoverWrap.widthAnchor, constant: -28).isActive = true

        let stack = NSStackView(views: [header, body, takeoverWrap, divider, footer])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 0
        stack.translatesAutoresizingMaskIntoConstraints = false
        blur.addSubview(stack)

        var cs: [NSLayoutConstraint] = [
            tint.leadingAnchor.constraint(equalTo: blur.leadingAnchor), tint.trailingAnchor.constraint(equalTo: blur.trailingAnchor),
            tint.topAnchor.constraint(equalTo: blur.topAnchor), tint.bottomAnchor.constraint(equalTo: blur.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: blur.leadingAnchor), stack.trailingAnchor.constraint(equalTo: blur.trailingAnchor),
            stack.topAnchor.constraint(equalTo: blur.topAnchor), stack.bottomAnchor.constraint(equalTo: blur.bottomAnchor),
            stack.widthAnchor.constraint(equalToConstant: width),
            appIcon.widthAnchor.constraint(equalToConstant: 18), appIcon.heightAnchor.constraint(equalToConstant: 18),
            statusDot.widthAnchor.constraint(equalToConstant: 8), statusDot.heightAnchor.constraint(equalToConstant: 8),
            divider.heightAnchor.constraint(equalToConstant: 1),
            stopButton.heightAnchor.constraint(equalToConstant: 24), openButton.heightAnchor.constraint(equalToConstant: 24),
            stopButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 52),
        ]
        for v in [header, body, takeoverWrap, divider, footer] { v.translatesAutoresizingMaskIntoConstraints = false; cs.append(v.widthAnchor.constraint(equalTo: stack.widthAnchor)) }
        for v in [reply, steps, composerBox] { v.translatesAutoresizingMaskIntoConstraints = false; cs.append(v.widthAnchor.constraint(equalTo: body.widthAnchor, constant: -28)) }
        NSLayoutConstraint.activate(cs)
        panel.contentView = blur
    }

    func row(_ label: String, _ status: String) -> NSView {
        let icon: NSView
        if status == "running" {
            let spin = NSProgressIndicator()
            spin.style = .spinning
            spin.controlSize = .small
            spin.startAnimation(nil)
            icon = spin
        } else {
            let symbol = status == "blocked" ? "shield.lefthalf.filled" : status == "error" ? "xmark.circle.fill" : "checkmark.circle.fill"
            let iv = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: status) ?? NSImage())
            iv.contentTintColor = status == "blocked" ? amber : status == "error" ? NSColor.systemRed.withAlphaComponent(0.85) : NSColor.white.withAlphaComponent(0.38)
            iv.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 11.5, weight: .semibold)
            icon = iv
        }
        icon.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([icon.widthAnchor.constraint(equalToConstant: 14), icon.heightAnchor.constraint(equalToConstant: 14)])
        let t: NSTextField
        if status == "running" {
            let s = ShimmerLabel(labelWithString: label)
            s.font = NSFont.systemFont(ofSize: 12.5, weight: .medium)
            s.textColor = .white
            s.lineBreakMode = .byTruncatingTail
            s.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            DispatchQueue.main.async { s.startShimmer() }
            t = s
        } else {
            t = text(label, 12.5, status == "blocked" ? .medium : .regular, status == "blocked" ? amber : status == "error" ? NSColor.systemRed.withAlphaComponent(0.85) : NSColor.white.withAlphaComponent(0.55))
        }
        let r = NSStackView(views: [icon, t])
        r.orientation = .horizontal
        r.alignment = .centerY
        r.spacing = 8
        return r
    }

    func update(_ p: JSON) {
        if let c = str(p["corner"]) { corner = c }
        if let c = p["collapsed"] as? Bool { collapsed = c }
        let labels = (p["labels"] as? [String: String]) ?? [:]
        title.stringValue = str(p["title"]) ?? "DeepSeek"
        // Every label comes localized from the plugin; English is only the fallback before the first update.
        input.placeholderString = labels["placeholder"] ?? "Message DeepSeek…"
        stopButton.title = labels["stop"] ?? "Stop"
        openButton.title = labels["open"] ?? "Open"
        collapseButton.toolTip = labels["collapse"] ?? "Collapse"
        expandButton.toolTip = labels["expand"] ?? "Open DeepSeek Harness"
        sendButton.toolTip = labels["send"] ?? "Send"
        statusText.stringValue = str(p["status"]) ?? ""
        currentText.stringValue = collapsed ? (str(p["current"]) ?? "") : ""
        currentText.isHidden = !collapsed
        state = str(p["state"]) ?? "running"
        statusDot.layer?.backgroundColor = (state == "needs-input" ? amber : brand).cgColor
        openButton.isHidden = (str(p["needsInput"]) ?? "").isEmpty
        if let t = p["takeover"] as? JSON {
            takeoverTitle.stringValue = str(t["title"]) ?? ""
            takeoverText.stringValue = str(t["text"]) ?? ""
            takeoverDone.title = str(t["done"]) ?? "Done"
            takeoverCancel.title = str(t["cancel"]) ?? "Cancel"
            takeoverMiddle.title = str(t["middle"]) ?? ""
            takeoverMiddle.isHidden = (str(t["middle"]) ?? "").isEmpty
            if takeoverBox.isHidden {
                takeoverBox.isHidden = false
                collapsed = false
                let pulse = CABasicAnimation(keyPath: "borderColor")
                pulse.fromValue = amber.withAlphaComponent(0.2).cgColor
                pulse.toValue = amber.cgColor
                pulse.duration = 0.9
                pulse.autoreverses = true
                pulse.repeatCount = .infinity
                takeoverBox.layer?.add(pulse, forKey: "pulse")
            }
            statusDot.layer?.backgroundColor = amber.cgColor
        } else if !takeoverBox.isHidden {
            takeoverBox.isHidden = true
            takeoverBox.layer?.removeAnimation(forKey: "pulse")
        }

        let newReply = str(p["reply"]) ?? ""
        if newReply != lastReply {
            lastReply = newReply
            let fadeIn = CATransition()
            fadeIn.type = .fade
            fadeIn.duration = 0.3
            reply.layer?.add(fadeIn, forKey: "reply")
            let para = NSMutableParagraphStyle()
            para.lineSpacing = 3
            reply.attributedStringValue = NSAttributedString(string: newReply, attributes: [
                .font: NSFont.systemFont(ofSize: 12.5), .foregroundColor: NSColor.white.withAlphaComponent(0.84), .paragraphStyle: para])
        }
        reply.isHidden = lastReply.isEmpty

        let list = (p["steps"] as? [JSON]) ?? []
        let signature = list.map { "\(str($0["label"]) ?? "")|\(str($0["status"]) ?? "")" }.joined(separator: "\n")
        if signature != lastSteps {
            let grew = list.count > lastSteps.split(separator: "\n").count || !signature.hasPrefix(lastSteps)
            lastSteps = signature
            let t = CATransition()
            t.type = grew ? .push : .fade
            t.subtype = .fromTop
            t.duration = 0.28
            t.timingFunction = smooth
            steps.layer?.add(t, forKey: "steps")
            for v in steps.arrangedSubviews { steps.removeArrangedSubview(v); v.removeFromSuperview() }
            for s in list { steps.addArrangedSubview(row(str(s["label"]) ?? "", str(s["status"]) ?? "done")) }
            steps.isHidden = list.isEmpty
        }
        layout(animate: panel.isVisible)
    }

    func targetFrame() -> NSRect {
        guard let content = panel.contentView else { return panel.frame }
        body.isHidden = collapsed
        content.layoutSubtreeIfNeeded()
        let size = NSSize(width: width, height: min(600, content.fittingSize.height))
        if placed {
            let old = panel.frame
            return NSRect(x: old.minX, y: old.maxY - size.height, width: size.width, height: size.height)
        }
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let left = corner.hasSuffix("left"), top = corner.hasPrefix("top")
        return NSRect(x: left ? screen.minX + 18 : screen.maxX - size.width - 18,
                      y: top ? screen.maxY - size.height - 18 : screen.minY + 18, width: size.width, height: size.height)
    }

    func layout(animate: Bool) {
        let frame = targetFrame()
        placed = true
        if animate {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.28
                ctx.timingFunction = smooth
                panel.animator().setFrame(frame, display: true)
            }
        } else {
            panel.setFrame(frame, display: true)
        }
    }

    /// Appear: from the morphing DSH snapshot, or with a small spring when there is none.
    func present(after delay: TimeInterval) {
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            if let layer = self.panel.contentView?.layer {
                let pop = CASpringAnimation(keyPath: "transform.scale")
                pop.fromValue = 0.94; pop.toValue = 1; pop.damping = 16; pop.stiffness = 260
                pop.duration = pop.settlingDuration
                layer.add(pop, forKey: "pop")
            }
            fade(self.panel, to: 1, 0.3)
        }
    }

    func dismiss(_ duration: TimeInterval = 0.22) {
        guard panel.isVisible else { return }
        fade(panel, to: 0, duration) { self.panel.orderOut(nil); self.placed = false }
    }

    /// The panel answers only the person at the keyboard and mouse. Input the agent posts carries our marker;
    /// it must never press Allow, Done, Stop or Send here (it could otherwise approve its own actions).
    func fromAgent() -> Bool {
        guard let e = NSApp.currentEvent?.cgEvent else { return false }
        return e.getIntegerValueField(.eventSourceUserData) == syntheticMarker
    }

    @objc func toggleCollapse() {
        if fromAgent() { return }
        collapsed.toggle()
        currentText.isHidden = !collapsed
        layout(animate: true)
    }
    @objc func stop() { if !fromAgent() { send(["event": "mini", "action": "stop"]) } }
    @objc func expand() { if !fromAgent() { send(["event": "mini", "action": "expand"]) } }
    @objc func takeoverFinished() { if !fromAgent() { send(["event": "mini", "action": "takeover-done"]) } }
    @objc func takeoverCancelled() { if !fromAgent() { send(["event": "mini", "action": "takeover-cancel"]) } }
    @objc func takeoverMiddlePicked() { if !fromAgent() { send(["event": "mini", "action": "takeover-middle"]) } }
    @objc func sendText() {
        if fromAgent() { return }
        let t = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        input.stringValue = ""
        send(["event": "mini", "action": "send", "text": t])
    }
}

var card: CardController?

/// Enter the live view: DSH morphs into the card, the edge glow fades in, the toast announces it.
func liveEnter(_ p: JSON) -> JSON {
    let bundleId = str(p["bundleId"]) ?? "com.deepseek.dsh"
    let quiet = bool(p["quiet"])
    let hasSnapshot = quiet ? false : onMain { morph.capture(bundleId: bundleId) != nil }
    onMain {
        let c = card ?? CardController()
        card = c
        c.placed = false
        c.collapsed = false
        c.lastSteps = ""; c.lastReply = ""
        c.update(p)
        let target = c.targetFrame()
        c.panel.setFrame(target, display: false)
        c.placed = true
        if hasSnapshot {
            morph.fly(from: morph.hostFrame, to: target, startAlpha: 1, endAlpha: 0.0, duration: 0.55) {}
            c.present(after: 0.3)
        } else {
            c.present(after: 0)
        }
        glow.set(max(glow.level, 1))
        if !quiet, let toast = str(p["toast"]), !toast.isEmpty { showToast(toast, flyTo: target) }
    }
    // Hide DSH under the snapshot so it never flashes.
    usleep(40_000)
    onMain { hiddenByHelper.insert(bundleId) }
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleId) { onMain { _ = app.hide() } }
    return ["entered": true, "morph": hasSnapshot]
}

/// Leave the live view: the card grows back into DSH.
func liveExit(_ p: JSON) -> JSON {
    let bundleId = str(p["bundleId"]) ?? "com.deepseek.dsh"
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    onMain {
        hiddenByHelper.remove(bundleId)
        glow.set(0)
        ghostController?.hide()
        guard let c = card, c.panel.isVisible else {
            for app in apps { app.unhide(); _ = app.activate(options: [.activateAllWindows]) }
            return
        }
        let from = c.panel.frame
        c.dismiss(0.18)
        if morph.image != nil && morph.hostFrame != .zero {
            morph.fly(from: from, to: morph.hostFrame, startAlpha: 0.0, endAlpha: 1, duration: 0.5) {
                for app in apps { app.unhide(); _ = app.activate(options: [.activateAllWindows]) }
            }
        } else {
            for app in apps { app.unhide(); _ = app.activate(options: [.activateAllWindows]) }
        }
    }
    return ["exited": true]
}

func mini(_ p: JSON) -> JSON {
    onMain {
        if !bool(p["show"]) { card?.dismiss(); return }
        let c = card ?? CardController()
        card = c
        c.update(p)
        if !c.panel.isVisible { c.present(after: 0) }
    }
    return ["shown": bool(p["show"])]
}

/// While an agent click lands where the card is, let it pass through to the app underneath.
func withPanelPassThrough<T>(_ point: CGPoint, _ body: () throws -> T) rethrows -> T {
    let hit: Bool = onMain {
        guard let panel = card?.panel, panel.isVisible else { return false }
        return panel.frame.contains(toAppKit(point))
    }
    if !hit { return try body() }
    onMain { card?.panel.ignoresMouseEvents = true; card?.panel.alphaValue = 0.15 }
    defer { onMain { card?.panel.ignoresMouseEvents = false; card?.panel.alphaValue = 1 } }
    return try body()
}

// MARK: Agent cursor — an arrow with a name tag, gliding along a gentle curve

final class GhostController {
    let window: NSWindow
    let pointer = CAShapeLayer()
    let tag = NSTextField(labelWithString: "")
    let tagBox = NSView()
    var position: CGPoint?            // AppKit global position of the tip
    var hideWork: DispatchWorkItem?
    var timer: Timer?
    let tip = CGPoint(x: 280, y: 64)   // tip of the arrow inside the window (AppKit coords, origin bottom-left)
    var tagOnLeft = false

    init() {
        window = overlayWindow(NSRect(x: 0, y: 0, width: 560, height: 70), level: cursorLevel)
        let root = window.contentView!.layer!
        // Classic arrow pointer, drawn tip-up at `tip`.
        let p = CGMutablePath()
        let pts: [(CGFloat, CGFloat)] = [(0, 0), (0, -17.5), (4.4, -13.6), (7.4, -20.6), (10.4, -19.4), (7.5, -12.6), (13, -12.6)]
        p.move(to: CGPoint(x: tip.x + pts[0].0, y: tip.y + pts[0].1))
        for q in pts.dropFirst() { p.addLine(to: CGPoint(x: tip.x + q.0, y: tip.y + q.1)) }
        p.closeSubpath()
        pointer.path = p
        pointer.fillColor = brand.cgColor
        pointer.strokeColor = NSColor.white.cgColor
        pointer.lineWidth = 1.6
        pointer.lineJoin = .round
        pointer.shadowColor = NSColor.black.cgColor
        pointer.shadowOpacity = 0.35
        pointer.shadowRadius = 3
        pointer.shadowOffset = CGSize(width: 0, height: -1)
        pointer.frame = root.bounds
        root.addSublayer(pointer)

        tagBox.wantsLayer = true
        tagBox.layer?.backgroundColor = brand.cgColor
        tagBox.layer?.cornerRadius = 7
        tagBox.layer?.shadowOpacity = 0.25
        tagBox.layer?.shadowRadius = 4
        tag.font = NSFont.systemFont(ofSize: 11.5, weight: .semibold)
        tag.textColor = .white
        tagBox.addSubview(tag)
        window.contentView?.addSubview(tagBox)
        setTag("DeepSeek")
    }

    func setTag(_ s: String) {
        tag.stringValue = s
        tag.sizeToFit()
        let w = min(250, tag.frame.width + 16)
        // Keep the tag on screen: flip it to the left of the pointer near the right edge.
        tagBox.frame = NSRect(x: tagOnLeft ? tip.x - w - 4 : tip.x + 12, y: tip.y - 40, width: w, height: 20)
        tag.frame = NSRect(x: 8, y: 2, width: w - 16, height: 16)
    }

    func place(_ p: CGPoint) {
        window.setFrameOrigin(NSPoint(x: p.x - tip.x, y: p.y - tip.y))
    }

    /// Glide to a CG global point; calls back when it arrives.
    func move(to cg: CGPoint, label: String, done: @escaping () -> Void) {
        let target = toAppKit(cg)
        let screen = NSScreen.screens.first(where: { $0.frame.contains(target) }) ?? NSScreen.main
        tagOnLeft = target.x + 270 > (screen?.frame.maxX ?? .greatestFiniteMagnitude)
        setTag(label)
        hideWork?.cancel()
        timer?.invalidate()
        let start = position ?? CGPoint(x: target.x - 60, y: target.y + 40)
        if !window.isVisible || window.alphaValue < 1 {
            place(start)
            window.alphaValue = 0
            window.orderFrontRegardless()
            fade(window, to: 1, 0.2)
        }
        let dx = target.x - start.x, dy = target.y - start.y
        let dist = (dx * dx + dy * dy).squareRoot()
        let duration = max(0.22, min(0.65, Double(dist) / 1400))
        // Bow the path a little to one side, like a hand moving a mouse.
        let control = CGPoint(x: start.x + dx * 0.5 - dy * 0.18, y: start.y + dy * 0.5 + dx * 0.18)
        let began = CACurrentMediaTime()
        timer = Timer(timeInterval: 1.0 / 120, repeats: true) { [weak self] t in
            guard let self else { t.invalidate(); return }
            var u = (CACurrentMediaTime() - began) / duration
            if u >= 1 { u = 1 }
            let e = u < 0.5 ? 4 * u * u * u : 1 - pow(-2 * u + 2, 3) / 2       // ease in-out cubic
            let a = 1 - e
            let pnt = CGPoint(x: a * a * start.x + 2 * a * e * control.x + e * e * target.x,
                              y: a * a * start.y + 2 * a * e * control.y + e * e * target.y)
            self.place(pnt)
            if u >= 1 {
                t.invalidate()
                self.position = target
                done()
            }
        }
        RunLoop.main.add(timer!, forMode: .common)
    }

    func press() {
        let squash = CABasicAnimation(keyPath: "transform.scale")
        squash.fromValue = 1; squash.toValue = 0.8; squash.duration = 0.09; squash.autoreverses = true
        pointer.anchorPoint = CGPoint(x: tip.x / pointer.bounds.width, y: tip.y / pointer.bounds.height)
        pointer.position = tip
        pointer.add(squash, forKey: "press")
        guard let p = position else { return }
        ripple(at: p)
    }

    func ripple(at p: NSPoint) {
        let size: CGFloat = 120
        let w = overlayWindow(NSRect(x: p.x - size / 2, y: p.y - size / 2, width: size, height: size), level: effectLevel)
        let ring = CAShapeLayer()
        ring.path = CGPath(ellipseIn: CGRect(x: size / 2 - 10, y: size / 2 - 10, width: 20, height: 20), transform: nil)
        ring.frame = CGRect(x: 0, y: 0, width: size, height: size)
        ring.fillColor = brand.withAlphaComponent(0.22).cgColor
        ring.strokeColor = brand.cgColor
        ring.lineWidth = 2.5
        w.contentView?.layer?.addSublayer(ring)
        w.orderFrontRegardless()
        let scale = CABasicAnimation(keyPath: "transform.scale")
        scale.fromValue = 0.4; scale.toValue = 2.6
        let opacity = CABasicAnimation(keyPath: "opacity")
        opacity.fromValue = 1; opacity.toValue = 0
        let g = CAAnimationGroup()
        g.animations = [scale, opacity]
        g.duration = 0.55
        g.timingFunction = smooth
        g.isRemovedOnCompletion = false
        g.fillMode = .forwards
        ring.add(g, forKey: "ripple")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { w.orderOut(nil) }
    }

    func scheduleHide() {
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.hide() }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 6, execute: work)
    }

    func hide() {
        timer?.invalidate()
        guard window.isVisible else { return }
        fade(window, to: 0, 0.3) { self.window.orderOut(nil) }
    }
}

var ghostController: GhostController?

/// No accessibility reads here: highlights use only frames the host passes in.
func elementFrame(at point: CGPoint) -> CGRect? { nil }

func ghost(_ p: JSON) throws -> JSON {
    if bool(p["hide"]) { onMain { ghostController?.hide() }; return ["shown": false] }
    let point = try pointFrom(p)
    let kind = str(p["kind"]) ?? "click"
    let highlightFrame: CGRect? = rectFrom(p["frame"]) ?? (bool(p["hitTest"]) && kind == "click" ? elementFrame(at: point) : nil)
    visualize(point, kind: kind, text: str(p["text"]), highlightFrame: highlightFrame)
    return ["shown": true]
}

/// Glide the agent cursor to a point, highlight the target, then press or pulse. Blocks until it lands.
func visualize(_ point: CGPoint, kind: String, text: String?, highlightFrame: CGRect?) {
    let label = text.map { "DeepSeek · \($0)" } ?? "DeepSeek"
    let arrived = DispatchSemaphore(value: 0)
    onMain {
        let g = ghostController ?? GhostController()
        ghostController = g
        g.move(to: point, label: label) { arrived.signal() }
    }
    _ = arrived.wait(timeout: .now() + 1.5)
    if let f = highlightFrame { onMain { highlight(f, hold: 0.7) } }
    onMain {
        if kind == "click" || kind == "type" { ghostController?.press() }
        ghostController?.scheduleHide()
    }
    usleep(kind == "click" ? 160_000 : 60_000)
}

// MARK: Highlight and observe sweep

func highlight(_ cg: CGRect, hold: TimeInterval) {
    let f = toAppKit(cg).insetBy(dx: -5, dy: -5)
    let pad: CGFloat = 20
    let w = overlayWindow(f.insetBy(dx: -pad, dy: -pad), level: effectLevel)
    let box = CAShapeLayer()
    let rect = CGRect(x: pad, y: pad, width: f.width, height: f.height)
    box.path = CGPath(roundedRect: rect, cornerWidth: 7, cornerHeight: 7, transform: nil)
    box.frame = CGRect(origin: .zero, size: w.frame.size)
    box.fillColor = brand.withAlphaComponent(0.12).cgColor
    box.strokeColor = brand.cgColor
    box.lineWidth = 2
    box.shadowColor = brand.cgColor
    box.shadowOpacity = 0.9
    box.shadowRadius = 10
    box.shadowOffset = .zero
    w.contentView?.layer?.addSublayer(box)
    w.alphaValue = 0
    w.orderFrontRegardless()
    let pop = CASpringAnimation(keyPath: "transform.scale")
    pop.fromValue = 1.12; pop.toValue = 1; pop.damping = 15; pop.stiffness = 300
    pop.duration = pop.settlingDuration
    box.anchorPoint = CGPoint(x: 0.5, y: 0.5)
    box.position = CGPoint(x: w.frame.width / 2, y: w.frame.height / 2)
    box.add(pop, forKey: "pop")
    fade(w, to: 1, 0.16)
    DispatchQueue.main.asyncAfter(deadline: .now() + hold) { fade(w, to: 0, 0.35) { w.orderOut(nil) } }
}

/// A soft band of light sweeping down a window: the agent is looking at it.
func sweep(_ cg: CGRect) {
    let f = toAppKit(cg)
    let w = overlayWindow(f, level: effectLevel)
    guard let root = w.contentView?.layer else { return }
    root.masksToBounds = true
    root.cornerRadius = 10
    let border = CAShapeLayer()
    border.path = CGPath(roundedRect: CGRect(origin: .zero, size: f.size).insetBy(dx: 1, dy: 1), cornerWidth: 10, cornerHeight: 10, transform: nil)
    border.fillColor = NSColor.clear.cgColor
    border.strokeColor = brand.withAlphaComponent(0.7).cgColor
    border.lineWidth = 2
    root.addSublayer(border)
    let bandHeight = min(180, f.height * 0.45)
    let band = CAGradientLayer()
    band.frame = CGRect(x: 0, y: f.height, width: f.width, height: bandHeight)
    band.colors = [NSColor.clear.cgColor, brand.withAlphaComponent(0.16).cgColor, NSColor.white.withAlphaComponent(0.18).cgColor, NSColor.clear.cgColor]
    band.locations = [0, 0.55, 0.8, 1]
    root.addSublayer(band)
    w.orderFrontRegardless()
    let move = CABasicAnimation(keyPath: "position.y")
    move.fromValue = f.height + bandHeight / 2
    move.toValue = -bandHeight / 2
    move.duration = 0.75
    move.timingFunction = glide
    band.add(move, forKey: "sweep")
    band.position.y = -bandHeight / 2
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { fade(w, to: 0, 0.3) { w.orderOut(nil) } }
}

// MARK: Keycast — shortcuts appear as keycaps at the bottom of the screen, like a presentation

var keycastWindow: NSWindow?
var keycastWork: DispatchWorkItem?

func keycast(_ keys: String, blocked: Bool = false, icon: String = "🛡") {
    guard let screen = NSScreen.main else { return }
    keycastWindow?.orderOut(nil)
    let font = NSFont.systemFont(ofSize: blocked ? 16 : 22, weight: .semibold)
    let label = blocked ? "\(icon)  \(keys)" : keys.split(separator: " ").map(String.init).joined(separator: "  ")
    let textSize = (label as NSString).size(withAttributes: [.font: font])
    let size = NSSize(width: textSize.width + 44, height: 52)
    let frame = NSRect(x: screen.frame.midX - size.width / 2, y: screen.frame.minY + 120, width: size.width, height: size.height)
    let w = overlayWindow(frame, level: cursorLevel)
    w.hasShadow = true
    guard let root = w.contentView?.layer else { return }
    let pill = CALayer()
    pill.frame = CGRect(origin: .zero, size: size)
    pill.cornerRadius = 14
    pill.backgroundColor = (blocked ? NSColor(srgbRed: 0.16, green: 0.11, blue: 0.04, alpha: 0.94) : NSColor(srgbRed: 0.08, green: 0.085, blue: 0.10, alpha: 0.9)).cgColor
    pill.borderColor = (blocked ? amber : brand.withAlphaComponent(0.55)).cgColor
    pill.borderWidth = blocked ? 1.6 : 1.2
    root.addSublayer(pill)
    let t = NSTextField(labelWithString: label)
    t.font = font
    t.textColor = blocked ? NSColor(srgbRed: 1, green: 0.85, blue: 0.6, alpha: 1) : .white
    t.frame = NSRect(x: 22, y: (size.height - textSize.height) / 2 - 1, width: textSize.width + 4, height: textSize.height + 2)
    w.contentView?.addSubview(t)
    w.alphaValue = 0
    w.orderFrontRegardless()
    root.anchorPoint = CGPoint(x: 0.5, y: 0.5)
    root.position = CGPoint(x: size.width / 2, y: size.height / 2)
    let pop = CASpringAnimation(keyPath: "transform.scale")
    pop.fromValue = 0.85; pop.toValue = 1; pop.damping = 14; pop.stiffness = 300
    pop.duration = pop.settlingDuration
    root.add(pop, forKey: "pop")
    fade(w, to: 1, 0.15)
    keycastWindow = w
    keycastWork?.cancel()
    let work = DispatchWorkItem { fade(w, to: 0, 0.35) { w.orderOut(nil) } }
    keycastWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + (blocked ? 2.6 : 1.4), execute: work)
}

func effect(_ p: JSON) throws -> JSON {
    guard let kind = str(p["kind"]) else { throw HelperError("BAD_ARGS", "missing kind") }
    switch kind {
    case "highlight":
        guard let r = rectFrom(p["frame"]) else { throw HelperError("BAD_ARGS", "missing frame") }
        onMain { highlight(r, hold: num(p["hold"]) ?? 0.8) }
    case "sweep":
        guard let r = rectFrom(p["frame"]) else { throw HelperError("BAD_ARGS", "missing frame") }
        onMain { sweep(r) }
    case "keys":
        let keys = str(p["text"]) ?? ""
        onMain { keycast(keys) }
    case "blocked":
        let text = str(p["text"]) ?? ""
        onMain { keycast(text, blocked: true) }
    case "warn":
        let text = str(p["text"]) ?? ""
        onMain { keycast(text, blocked: true, icon: "⚠️") }
    case "glow":
        let level = int(p["level"]) ?? 1
        onMain { glow.set(level) }
    default: throw HelperError("BAD_ARGS", "unknown effect \(kind)")
    }
    return ["done": true]
}

/// Apps this helper hid; brought back if the host disappears while they are hidden.
var hiddenByHelper = Set<String>()

func restoreHidden() {
    for bundleId in hiddenByHelper {
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleId) { app.unhide() }
    }
    hiddenByHelper.removeAll()
}

/// Hide or bring back an application (DeepSeek Harness itself, while the card stands in for it).
func appVisibility(_ p: JSON) throws -> JSON {
    guard let bundleId = str(p["bundleId"]) else { throw HelperError("BAD_ARGS", "missing bundleId") }
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    guard !apps.isEmpty else { throw HelperError("APP_NOT_RUNNING", "\(bundleId) is not running") }
    onMain {
        if bool(p["hide"]) { hiddenByHelper.insert(bundleId) } else { hiddenByHelper.remove(bundleId) }
        for app in apps {
            if bool(p["hide"]) { _ = app.hide() }
            else {
                app.unhide()
                if bool(p["activate"]) { _ = app.activate(options: [.activateAllWindows]) }
            }
        }
    }
    return ["done": true]
}

// MARK: - Dispatch

func handle(_ method: String, _ p: JSON) throws -> Any {
    switch method {
    case "ping": return ["pong": true, "pid": Int(getpid())]
    case "frontmost": return frontmost()
    case "mini": return mini(p)
    case "liveEnter": return liveEnter(p)
    case "liveExit": return liveExit(p)
    case "effect": return try effect(p)
    case "appVisibility": return try appVisibility(p)
    default: throw HelperError("UNKNOWN_METHOD", "unknown method \(method)")
    }
}

let requestQueue = DispatchQueue(label: "look-helper.requests")

func readLoop() {
    while let line = readLine(strippingNewline: true) {
        guard !line.isEmpty, let data = line.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? JSON else { continue }
        let id = msg["id"] ?? NSNull()
        let method = str(msg["method"]) ?? ""
        let params = (msg["params"] as? JSON) ?? [:]
        requestQueue.async {
            do {
                let result = try handle(method, params)
                send(["id": id, "ok": true, "result": result])
            } catch let e as HelperError {
                send(["id": id, "ok": false, "error": ["code": e.code, "message": e.message]])
            } catch {
                send(["id": id, "ok": false, "error": ["code": "INTERNAL", "message": error.localizedDescription]])
            }
        }
    }
    // The host closed stdin: it is gone, so leave too, but never leave DSH hidden behind us.
    requestQueue.sync {}
    DispatchQueue.main.sync { restoreHidden() }
    exit(0)
}

signal(SIGPIPE, SIG_IGN)
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler { restoreHidden(); exit(0) }
termSource.resume()
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
Thread.detachNewThread { readLoop() }
send(["event": "ready", "pid": Int(getpid())])
application.run()
