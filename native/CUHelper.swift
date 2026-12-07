// cu-helper — native half of dsh-computer-use.
//
// A long-running process spawned by the DSH host. It reads one JSON request per line on stdin:
//   {"id": 1, "method": "captureWindow", "params": {...}}
// and writes one JSON line per reply on stdout:
//   {"id": 1, "ok": true, "result": {...}}   or   {"id": 1, "ok": false, "error": {"code": "...", "message": "..."}}
// Unsolicited events have no id: {"event": "abort", "reason": "escape"}.
//
// Every coordinate in this protocol is in global display points with the origin at the top-left of the
// main display (the CoreGraphics convention). Screenshot pixels are mapped to points by the host.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit
import UniformTypeIdentifiers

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

// MARK: - Event posting

/// Marker stamped on every synthetic event so the Esc monitor can tell our keys from the user's.
let syntheticMarker: Int64 = 0x4453_4843 // "DSHC"
/// A private event state: the user's held keys and buttons never leak into the agent's events (a held ⌘ would
/// turn a background scroll into a zoom), and the agent's events never change what the user's keyboard reports.
let eventSource = CGEventSource(stateID: .privateState)

/// Where the user's pointer is now (full-screen actions put it back afterwards).
func pointerLocation() -> CGPoint? { CGEvent(source: nil)?.location }

/// Put the user's pointer back where it was before a full-screen action, so the agent borrows it only briefly.
func restorePointer(_ p: JSON, _ before: CGPoint?) {
    guard bool(p["restoreCursor"]), let before else { return }
    usleep(30_000)
    CGWarpMouseCursorPosition(before)
    CGAssociateMouseAndMouseCursorPosition(1)
}

/// Input generation: bumped by Esc or a host "cancelInput", so long typing, key repeats, drags and scrolls
/// stop between events instead of running to the end after the user said stop.
let cancelLock = NSLock()
var inputGeneration = 0
func currentGeneration() -> Int { cancelLock.lock(); defer { cancelLock.unlock() }; return inputGeneration }
func cancelInput() { cancelLock.lock(); inputGeneration += 1; cancelLock.unlock() }
func checkCancelled(_ generation: Int) throws {
    if currentGeneration() != generation { throw HelperError("CANCELLED", "input was stopped before it finished; observe the app before doing anything else") }
}

func stamp(_ event: CGEvent) { event.setIntegerValueField(.eventSourceUserData, value: syntheticMarker) }

func deliver(_ event: CGEvent, pid: pid_t?, windowId: CGWindowID?) {
    stamp(event)
    if let pid {
        if let windowId {
            // Fields 91/92: window under the pointer / window that can handle the event. Lets the target
            // app route a background mouse event to the right window without moving the real cursor.
            if let f91 = CGEventField(rawValue: 91) { event.setIntegerValueField(f91, value: Int64(windowId)) }
            if let f92 = CGEventField(rawValue: 92) { event.setIntegerValueField(f92, value: Int64(windowId)) }
        }
        event.postToPid(pid)
    } else {
        event.post(tap: .cghidEventTap)
    }
}

func modifierFlags(_ names: [String]) throws -> CGEventFlags {
    var flags: CGEventFlags = []
    for raw in names {
        switch raw.lowercased() {
        case "cmd", "command", "super", "meta", "win": flags.insert(.maskCommand)
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "option", "opt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "fn": flags.insert(.maskSecondaryFn)
        default: throw HelperError("BAD_ARGS", "unknown modifier \(raw)")
        }
    }
    return flags
}

func mouseTypes(_ button: String) throws -> (down: CGEventType, up: CGEventType, drag: CGEventType, button: CGMouseButton) {
    switch button {
    case "left": return (.leftMouseDown, .leftMouseUp, .leftMouseDragged, .left)
    case "right": return (.rightMouseDown, .rightMouseUp, .rightMouseDragged, .right)
    case "middle": return (.otherMouseDown, .otherMouseUp, .otherMouseDragged, .center)
    default: throw HelperError("BAD_ARGS", "unknown button \(button)")
    }
}

func mouseEvent(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton) throws -> CGEvent {
    guard let e = CGEvent(mouseEventSource: eventSource, mouseType: type, mouseCursorPosition: point, mouseButton: button) else {
        throw HelperError("EVENT_FAILED", "could not create mouse event")
    }
    return e
}

func doClick(_ p: JSON) throws -> JSON {
    if p["pid"] == nil, let x = num(p["x"]), let y = num(p["y"]) {
        var q = p; q["passThrough"] = true
        return try withPanelPassThrough(CGPoint(x: x, y: y)) { try doClickInner(q) }
    }
    return try doClickInner(p)
}

func doClickInner(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    let pid = int(p["pid"]).map { pid_t($0) }
    let windowId = int(p["windowId"]).map { CGWindowID($0) }
    let t = try mouseTypes(str(p["button"]) ?? "left")
    let clicks = max(1, min(3, int(p["clicks"]) ?? 1))
    let flags = try modifierFlags((p["modifiers"] as? [String]) ?? [])
    let holdMs = max(0, int(p["holdMs"]) ?? 0)
    let before = pid == nil ? pointerLocation() : nil
    defer { restorePointer(p, before) }
    if pid == nil {
        let move = try mouseEvent(.mouseMoved, point, t.button)
        move.flags = flags
        deliver(move, pid: nil, windowId: nil)
        usleep(15_000)
    }
    let generation = currentGeneration()
    for n in 1...clicks {
        try checkCancelled(generation)
        let down = try mouseEvent(t.down, point, t.button)
        down.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        down.flags = flags
        deliver(down, pid: pid, windowId: windowId)
        usleep(useconds_t(holdMs > 0 ? holdMs * 1000 : 12_000))
        let up = try mouseEvent(t.up, point, t.button)
        up.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        up.flags = flags
        deliver(up, pid: pid, windowId: windowId)
        if n < clicks { usleep(40_000) }
    }
    return ["dispatched": true, "x": point.x, "y": point.y, "background": pid != nil]
}

func doMove(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    let pid = int(p["pid"]).map { pid_t($0) }
    let e = try mouseEvent(.mouseMoved, point, .left)
    deliver(e, pid: pid, windowId: int(p["windowId"]).map { CGWindowID($0) })
    return ["dispatched": true]
}

/// A full-screen button press that started over the card: the card lets input through until the release.
var heldThroughPanel = false

func doButton(_ p: JSON, down: Bool) throws -> JSON {
    let point: CGPoint
    if p["x"] != nil { point = try pointFrom(p) } else { point = CGEvent(source: nil)?.location ?? .zero }
    let t = try mouseTypes(str(p["button"]) ?? "left")
    let e = try mouseEvent(down ? t.down : t.up, point, t.button)
    let pid = int(p["pid"]).map { pid_t($0) }
    if pid == nil && down {
        let hit: Bool = onMain { card.map { $0.panel.isVisible && $0.panel.frame.contains(toAppKit(point)) } ?? false }
        if hit { heldThroughPanel = true; onMain { card?.panel.ignoresMouseEvents = true; card?.panel.alphaValue = 0.15 } }
    }
    deliver(e, pid: pid, windowId: int(p["windowId"]).map { CGWindowID($0) })
    if pid == nil && !down && heldThroughPanel {
        heldThroughPanel = false
        usleep(30_000)
        onMain { card?.panel.ignoresMouseEvents = false; card?.panel.alphaValue = 1 }
    }
    return ["dispatched": true]
}

func doDrag(_ p: JSON) throws -> JSON {
    // A straight drag (from, to) or one through several points (path: [{x, y}, …], at least two).
    var points: [CGPoint] = []
    if let path = p["path"] as? [JSON] { points = try path.map { try pointFrom($0) } }
    else if let from = p["from"] as? JSON, let to = p["to"] as? JSON { points = [try pointFrom(from), try pointFrom(to)] }
    guard points.count >= 2, points.count <= 20 else { throw HelperError("BAD_ARGS", "drag needs from/to, or a path of 2 to 20 points") }
    if p["pid"] == nil {
        // Full-screen drags pass through the card at either end, like clicks.
        return try withPanelPassThrough(points[0]) { try withPanelPassThrough(points[points.count - 1]) { try doDragInner(p, points) } }
    }
    return try doDragInner(p, points)
}

func doDragInner(_ p: JSON, _ points: [CGPoint]) throws -> JSON {
    let pid = int(p["pid"]).map { pid_t($0) }
    let windowId = int(p["windowId"]).map { CGWindowID($0) }
    let t = try mouseTypes(str(p["button"]) ?? "left")
    let steps = max(2, int(p["steps"]) ?? 20)
    let duration = max(50, int(p["durationMs"]) ?? 400)
    let a = points[0], end = points[points.count - 1]
    let before = pid == nil ? pointerLocation() : nil
    defer { restorePointer(p, before) }
    if pid == nil { deliver(try mouseEvent(.mouseMoved, a, t.button), pid: nil, windowId: nil); usleep(20_000) }
    deliver(try mouseEvent(t.down, a, t.button), pid: pid, windowId: windowId)
    usleep(60_000)
    let generation = currentGeneration()
    // The steps are shared between the segments, so a long path takes about as long as a straight drag.
    let perSegment = max(2, steps / (points.count - 1))
    for (from, to) in zip(points, points.dropFirst()) {
        for i in 1...perSegment {
            if currentGeneration() != generation {
                // Never leave the button held down.
                deliver(try mouseEvent(t.up, end, t.button), pid: pid, windowId: windowId)
                try checkCancelled(generation)
            }
            let f = Double(i) / Double(perSegment)
            let q = CGPoint(x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f)
            deliver(try mouseEvent(t.drag, q, t.button), pid: pid, windowId: windowId)
            usleep(useconds_t(duration * 1000 / (perSegment * (points.count - 1))))
        }
    }
    usleep(60_000)
    deliver(try mouseEvent(t.up, end, t.button), pid: pid, windowId: windowId)
    return ["dispatched": true]
}

func doScroll(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    let pid = int(p["pid"]).map { pid_t($0) }
    let dx = Int32(int(p["dx"]) ?? 0), dy = Int32(int(p["dy"]) ?? 0)
    let before = pid == nil ? pointerLocation() : nil
    defer { restorePointer(p, before) }
    if pid == nil { deliver(try mouseEvent(.mouseMoved, point, .left), pid: nil, windowId: nil); usleep(15_000) }
    // Deliver in small ticks: many apps ignore one huge delta.
    let ticks = max(abs(dx), abs(dy))
    let generation = currentGeneration()
    for i in 0..<max(1, ticks) {
        try checkCancelled(generation)
        let sx: Int32 = i < abs(dx) ? (dx > 0 ? 1 : -1) : 0
        let sy: Int32 = i < abs(dy) ? (dy > 0 ? 1 : -1) : 0
        guard let e = CGEvent(scrollWheelEvent2Source: eventSource, units: .line, wheelCount: 2, wheel1: sy * 3, wheel2: sx * 3, wheel3: 0) else {
            throw HelperError("EVENT_FAILED", "could not create scroll event")
        }
        e.location = point
        deliver(e, pid: pid, windowId: int(p["windowId"]).map { CGWindowID($0) })
        usleep(12_000)
    }
    return ["dispatched": true]
}

// MARK: Keyboard

let keyCodes: [String: CGKeyCode] = {
    var m: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
        "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
        "=": 24, "equal": 24, "9": 25, "7": 26, "-": 27, "minus": 27, "8": 28, "0": 29, "]": 30, "bracketright": 30,
        "o": 31, "u": 32, "[": 33, "bracketleft": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "apostrophe": 39,
        "quote": 39, "k": 40, ";": 41, "semicolon": 41, "\\": 42, "backslash": 42, ",": 43, "comma": 43, "/": 44,
        "slash": 44, "n": 45, "m": 46, ".": 47, "period": 47, "`": 50, "grave": 50, "backtick": 50,
        "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
        "forwarddelete": 117, "forward_delete": 117, "home": 115, "end": 119, "pageup": 116, "page_up": 116, "prior": 116,
        "pagedown": 121, "page_down": 121, "next": 121, "left": 123, "right": 124, "down": 125, "up": 126,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109,
        "f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
        "capslock": 57, "help": 114, "insert": 114, "kp_enter": 76,
        "cmd": 55, "command": 55, "super": 55, "meta": 55, "shift": 56, "alt": 58, "option": 58, "opt": 58,
        "ctrl": 59, "control": 59, "fn": 63,
    ]
    m["arrowleft"] = 123; m["arrowright"] = 124; m["arrowdown"] = 125; m["arrowup"] = 126
    return m
}()
let modifierNames: Set<String> = ["cmd", "command", "super", "meta", "win", "ctrl", "control", "alt", "option", "opt", "shift", "fn"]

func parseCombo(_ combo: String) throws -> (code: CGKeyCode, flags: CGEventFlags) {
    // "cmd+shift+t", "ctrl+Return", "+" alone, "cmd++" (cmd and the + key on the = key with shift).
    var parts = combo.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
    if combo.hasSuffix("++") || combo == "+" { parts = Array(parts.dropLast(2)) + ["shift", "="] }
    parts = parts.filter { !$0.isEmpty }
    guard let last = parts.last else { throw HelperError("BAD_ARGS", "empty key") }
    let mods = parts.dropLast().map { $0.lowercased() }
    for m in mods where !modifierNames.contains(m) { throw HelperError("BAD_ARGS", "unknown modifier \(m) in \(combo)") }
    var flags = try modifierFlags(Array(mods))
    let key = last.count == 1 ? last : last.lowercased()
    if let code = keyCodes[key.lowercased()] {
        if key.count == 1, key != key.lowercased() { flags.insert(.maskShift) }
        return (code, flags)
    }
    throw HelperError("BAD_ARGS", "unknown key \(last)")
}

func postKey(_ code: CGKeyCode, _ flags: CGEventFlags, down: Bool, pid: pid_t?) throws {
    guard let e = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: down) else {
        throw HelperError("EVENT_FAILED", "could not create key event")
    }
    e.flags = flags
    deliver(e, pid: pid, windowId: nil)
}

func doKey(_ p: JSON) throws -> JSON {
    guard let text = str(p["keys"]), !text.isEmpty else { throw HelperError("BAD_ARGS", "missing keys") }
    let pid = int(p["pid"]).map { pid_t($0) }
    let repeatCount = max(1, min(100, int(p["repeat"]) ?? 1))
    let combos = text.split(separator: " ").map(String.init)
    let parsed = try combos.map(parseCombo)
    let generation = currentGeneration()
    for _ in 0..<repeatCount {
        for (code, flags) in parsed {
            try checkCancelled(generation)
            try postKey(code, flags, down: true, pid: pid)
            usleep(10_000)
            try postKey(code, flags, down: false, pid: pid)
            usleep(25_000)
        }
    }
    return ["dispatched": true]
}

func doKeyToggle(_ p: JSON, down: Bool) throws -> JSON {
    guard let key = str(p["key"]) else { throw HelperError("BAD_ARGS", "missing key") }
    let (code, flags) = try parseCombo(key)
    try postKey(code, flags, down: down, pid: int(p["pid"]).map { pid_t($0) })
    return ["dispatched": true]
}

func doType(_ p: JSON) throws -> JSON {
    guard let text = str(p["text"]) else { throw HelperError("BAD_ARGS", "missing text") }
    let pid = int(p["pid"]).map { pid_t($0) }
    let generation = currentGeneration()
    // Chunks hold whole scalars only, so a surrogate pair (emoji, rare CJK) is never split across events.
    var chunks: [[UniChar]] = []
    var current: [UniChar] = []
    func flush() throws {
        if !current.isEmpty { chunks.append(current); current = [] }
        for chunk in chunks {
            try checkCancelled(generation)
            for down in [true, false] {
                guard let e = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: down) else {
                    throw HelperError("EVENT_FAILED", "could not create key event")
                }
                chunk.withUnsafeBufferPointer { e.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                deliver(e, pid: pid, windowId: nil)
            }
            usleep(12_000)
        }
        chunks.removeAll()
    }
    for scalar in text.unicodeScalars {
        if scalar == "\n" || scalar == "\r" {
            try flush(); try checkCancelled(generation); try postKey(36, [], down: true, pid: pid); try postKey(36, [], down: false, pid: pid); usleep(12_000)
        } else if scalar == "\t" {
            try flush(); try postKey(48, [], down: true, pid: pid); try postKey(48, [], down: false, pid: pid); usleep(12_000)
        } else {
            let units = Array(String(scalar).utf16)
            if current.count + units.count > 16 { chunks.append(current); current = [] }
            current.append(contentsOf: units)
        }
    }
    try flush()
    return ["dispatched": true, "characters": text.count]
}

// MARK: - Applications

func appJSON(_ app: NSRunningApplication) -> JSON {
    var d: JSON = ["name": app.localizedName ?? "", "pid": Int(app.processIdentifier), "active": app.isActive, "hidden": app.isHidden, "running": true]
    if let b = app.bundleIdentifier { d["bundleId"] = b }
    if let u = app.bundleURL { d["path"] = u.path }
    return d
}

func installedApps() -> [JSON] {
    let fm = FileManager.default
    var roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities"]
    roots.append((NSHomeDirectory() as NSString).appendingPathComponent("Applications"))
    var seen = Set<String>()
    var out: [JSON] = []
    for root in roots {
        guard let items = try? fm.contentsOfDirectory(atPath: root) else { continue }
        for item in items {
            let path = (root as NSString).appendingPathComponent(item)
            var candidates: [String] = []
            if item.hasSuffix(".app") { candidates = [path] }
            else if let sub = try? fm.contentsOfDirectory(atPath: path) {
                candidates = sub.filter { $0.hasSuffix(".app") }.map { (path as NSString).appendingPathComponent($0) }
            }
            for appPath in candidates where !seen.contains(appPath) {
                seen.insert(appPath)
                let bundle = Bundle(path: appPath)
                let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                    ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
                    ?? ((appPath as NSString).lastPathComponent as NSString).deletingPathExtension
                var d: JSON = ["name": name, "path": appPath, "running": false]
                if let b = bundle?.bundleIdentifier { d["bundleId"] = b }
                out.append(d)
            }
        }
    }
    return out
}

func regularApps() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
}

func listApps(_ p: JSON) -> JSON {
    let query = (str(p["query"]) ?? "").lowercased()
    func match(_ d: JSON) -> Bool {
        if query.isEmpty { return true }
        return [d["name"], d["bundleId"], d["path"]].compactMap { $0 as? String }.contains { $0.lowercased().contains(query) }
    }
    let running = regularApps().map(appJSON).filter(match)
    let runningPaths = Set(running.compactMap { $0["path"] as? String })
    let installed = bool(p["includeInstalled"]) || !query.isEmpty
        ? installedApps().filter { !runningPaths.contains($0["path"] as? String ?? "") }.filter(match)
        : []
    return ["running": running, "installed": Array(installed.prefix(200))]
}

/// Resolve a user/model supplied app reference (bundle id, name, or path) to one application.
func resolveApp(_ p: JSON) throws -> JSON {
    guard let ref = str(p["app"])?.trimmingCharacters(in: .whitespaces), !ref.isEmpty else { throw HelperError("BAD_ARGS", "missing app") }
    let lower = ref.lowercased()
    let running = regularApps()
    if let pid = Int(ref), let app = running.first(where: { Int($0.processIdentifier) == pid }) { return appJSON(app) }
    let byRunning = running.first { ($0.bundleIdentifier ?? "").lowercased() == lower }
        ?? running.first { ($0.localizedName ?? "").lowercased() == lower }
        ?? running.first { ($0.bundleURL?.path ?? "").lowercased() == lower }
        ?? running.first { (($0.bundleURL?.lastPathComponent ?? "") as NSString).deletingPathExtension.lowercased() == lower }
    if let app = byRunning { return appJSON(app) }
    if ref.hasPrefix("/"), let bundle = Bundle(path: ref) {
        var d: JSON = ["name": (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? ref, "path": ref, "running": false]
        if let b = bundle.bundleIdentifier { d["bundleId"] = b }
        return d
    }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: ref), let bundle = Bundle(url: url) {
        return ["name": (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? ref, "path": url.path, "bundleId": ref, "running": false]
    }
    let installed = installedApps()
    if let d = installed.first(where: { ($0["name"] as? String ?? "").lowercased() == lower })
        ?? installed.first(where: { ((($0["path"] as? String ?? "") as NSString).lastPathComponent as NSString).deletingPathExtension.lowercased() == lower }) {
        return d
    }
    let partial = (running.map(appJSON) + installed).filter { ($0["name"] as? String ?? "").lowercased().contains(lower) }
    if partial.count == 1 { return partial[0] }
    if partial.count > 1 {
        let names = partial.prefix(8).compactMap { $0["name"] as? String }.joined(separator: ", ")
        throw HelperError("APP_AMBIGUOUS", "\"\(ref)\" matches several applications: \(names)")
    }
    throw HelperError("APP_NOT_FOUND", "no application matches \"\(ref)\"")
}

func runningApp(_ p: JSON) throws -> NSRunningApplication {
    guard let pid = int(p["pid"]), let app = NSRunningApplication(processIdentifier: pid_t(pid)) else {
        throw HelperError("APP_NOT_RUNNING", "application is not running")
    }
    return app
}

func openApp(_ p: JSON) throws -> JSON {
    let activate = bool(p["activate"])
    if let bundleId = str(p["bundleId"]), let app = regularApps().first(where: { $0.bundleIdentifier == bundleId }) {
        if activate { onMain { _ = app.activate(options: [.activateAllWindows]) } }
        if app.isHidden && activate { app.unhide() }
        return appJSON(app)
    }
    guard let path = str(p["path"]) ?? str(p["bundleId"]).flatMap({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0)?.path }) else {
        throw HelperError("APP_NOT_FOUND", "no path to launch")
    }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = activate
    config.hides = false
    let app: NSRunningApplication = try blocking {
        try await NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: config)
    }
    // Wait briefly for the first window so the next screenshot has something to capture.
    for _ in 0..<40 {
        if !windowsFor(pid: app.processIdentifier).isEmpty { break }
        usleep(100_000)
    }
    return appJSON(app)
}

func focusApp(_ p: JSON) throws -> JSON {
    let app = try runningApp(p)
    if app.isHidden { app.unhide() }
    let ok = onMain { app.activate(options: [.activateAllWindows]) }
    usleep(150_000)
    return ["dispatched": ok, "active": app.isActive]
}

func frontmost() -> JSON {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return appJSON(app)
}

// MARK: - Windows and displays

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

func windowFrame(_ id: CGWindowID) -> CGRect? {
    guard let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [JSON], let w = info.first,
          let d = w[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: d as CFDictionary)
}

/// The topmost on-screen window under a global point, skipping this helper's overlay. Menu bar and Dock
/// windows are reported with their layer so the host can map them to the app that owns the interaction.
func windowAt(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [JSON] else { return [:] }
    let me = Int(getpid())
    for w in info {
        let ownerName = (w[kCGWindowOwnerName as String] as? String) ?? ""
        // Transient system UI (the screenshot tool's capture layer) is never the app being clicked.
        if ["Screenshot", "screencaptureui", "Window Server"].contains(ownerName) && (int(w[kCGWindowLayer as String]) ?? 0) != 24 && (int(w[kCGWindowLayer as String]) ?? 0) != 25 { continue }
        guard let owner = int(w[kCGWindowOwnerPID as String]), owner != me,
              let boundsDict = w[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: boundsDict as CFDictionary),
              bounds.contains(point), (num(w[kCGWindowAlpha as String]) ?? 1) > 0 else { continue }
        let layer = int(w[kCGWindowLayer as String]) ?? 0
        var d: JSON = ["pid": owner, "windowId": int(w[kCGWindowNumber as String]) ?? 0, "layer": layer,
                       "owner": (w[kCGWindowOwnerName as String] as? String) ?? ""]
        if let app = NSRunningApplication(processIdentifier: pid_t(owner)) {
            d["bundleId"] = app.bundleIdentifier ?? ""
            d["name"] = app.localizedName ?? ""
            if let u = app.bundleURL { d["path"] = u.path }
        }
        return d
    }
    return ["desktop": true]
}

func displays() -> [JSON] {
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    CGGetActiveDisplayList(count, &ids, &count)
    let screens = onMain { NSScreen.screens.map { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0 } }
    let names = onMain { NSScreen.screens.map { $0.localizedName } }
    return ids.map { id in
        let bounds = CGDisplayBounds(id)
        let mode = CGDisplayCopyDisplayMode(id)
        let scale = mode.map { Double($0.pixelWidth) / max(1, Double($0.width)) } ?? 1
        var d: JSON = ["id": Int(id), "frame": rectJSON(bounds), "scale": scale, "main": CGDisplayIsMain(id) != 0]
        if let i = screens.firstIndex(of: id) { d["name"] = names[i] }
        return d
    }
}

// MARK: - Capture

func targetSize(points: CGSize, scale: Double, maxEdge: Double, maxPixels: Double) -> (Int, Int) {
    var w = Double(points.width) * scale, h = Double(points.height) * scale
    let edge = max(w, h)
    if edge > maxEdge { let f = maxEdge / edge; w *= f; h *= f }
    if w * h > maxPixels { let f = (maxPixels / (w * h)).squareRoot(); w *= f; h *= f }
    return (max(1, Int(w.rounded())), max(1, Int(h.rounded())))
}

func encode(_ image: CGImage, format: String, quality: Double) throws -> (Data, String) {
    let data = NSMutableData()
    let type = format == "png" ? UTType.png.identifier : UTType.jpeg.identifier
    guard let dest = CGImageDestinationCreateWithData(data, type as CFString, 1, nil) else {
        throw HelperError("ENCODE_FAILED", "could not create image destination")
    }
    let props: [CFString: Any] = format == "png" ? [:] : [kCGImageDestinationLossyCompressionQuality: quality]
    CGImageDestinationAddImage(dest, image, props as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { throw HelperError("ENCODE_FAILED", "could not encode image") }
    return (data as Data, format == "png" ? "image/png" : "image/jpeg")
}

func captureOptions(_ p: JSON) -> (maxEdge: Double, maxPixels: Double, format: String, quality: Double) {
    (num(p["maxEdge"]) ?? 1456, num(p["maxPixels"]) ?? 1_150_000, str(p["format"]) ?? "jpeg", num(p["quality"]) ?? 0.82)
}

func screenRecordingDenied(_ error: Error) -> HelperError {
    HelperError("SCREEN_RECORDING_DENIED", "Screen capture failed (\(error.localizedDescription)). Grant Screen Recording to DeepSeek Harness in System Settings → Privacy & Security, then restart it.")
}

func captureWindow(_ p: JSON) throws -> JSON {
    guard let id = int(p["windowId"]) else { throw HelperError("BAD_ARGS", "missing windowId") }
    let opts = captureOptions(p)
    let region = rectFrom(p["region"]) // window-local points
    let result: (CGImage, CGRect, Double) = try blocking {
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) }
        catch { throw screenRecordingDenied(error) }
        guard let window = content.windows.first(where: { Int($0.windowID) == id }) else {
            throw HelperError("WINDOW_NOT_FOUND", "window \(id) no longer exists")
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = Double(filter.pointPixelScale)
        let frame = window.frame
        let config = SCStreamConfiguration()
        let sourceSize = region?.size ?? frame.size
        if let region { config.sourceRect = region }
        let (w, h) = targetSize(points: sourceSize, scale: scale, maxEdge: opts.maxEdge, maxPixels: opts.maxPixels)
        config.width = w; config.height = h
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.shouldBeOpaque = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return (image, frame, scale)
    }
    let (data, mime) = try encode(result.0, format: opts.format, quality: opts.quality)
    return [
        "data": data.base64EncodedString(), "mimeType": mime, "width": result.0.width, "height": result.0.height,
        "windowFrame": rectJSON(result.1), "scale": result.2,
        "region": rectJSON(region ?? CGRect(origin: .zero, size: result.1.size)),
    ]
}

func captureDisplay(_ p: JSON) throws -> JSON {
    let opts = captureOptions(p)
    let displayId = int(p["displayId"]).map { CGDirectDisplayID($0) } ?? CGMainDisplayID()
    let region = rectFrom(p["region"]) // display-local points
    let exclude = Set(((p["excludePids"] as? [Any]) ?? []).compactMap(int) + [Int(getpid())])
    let excludeBundles = Set(((p["excludeBundleIds"] as? [Any]) ?? []).compactMap { $0 as? String })
    let result: (CGImage, CGRect) = try blocking {
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true) }
        catch { throw screenRecordingDenied(error) }
        guard let display = content.displays.first(where: { $0.displayID == displayId }) else {
            throw HelperError("DISPLAY_NOT_FOUND", "display \(displayId) is not connected")
        }
        let excluded = content.applications.filter { exclude.contains(Int($0.processID)) || excludeBundles.contains($0.bundleIdentifier) }
        let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
        let scale = Double(filter.pointPixelScale)
        let bounds = CGDisplayBounds(displayId)
        let config = SCStreamConfiguration()
        if let region { config.sourceRect = region }
        let (w, h) = targetSize(points: region?.size ?? bounds.size, scale: scale, maxEdge: opts.maxEdge, maxPixels: opts.maxPixels)
        config.width = w; config.height = h
        config.showsCursor = bool(p["showCursor"])
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return (image, bounds)
    }
    let (data, mime) = try encode(result.0, format: opts.format, quality: opts.quality)
    return [
        "data": data.base64EncodedString(), "mimeType": mime, "width": result.0.width, "height": result.0.height,
        "displayFrame": rectJSON(result.1), "displayId": Int(displayId),
        "region": rectJSON(region ?? CGRect(origin: .zero, size: result.1.size)),
    ]
}

// MARK: - Accessibility

var elements: [String: (pid: Int, element: AXUIElement)] = [:]
var elementCounter = 0
/// Element ids stay stable: the same control gets the same id on every read, for as long as it exists,
/// so an id from an earlier listing still works. Lookup by CFHash, oldest ids dropped beyond the limit.
var elementBuckets: [Int: [String]] = [:]
var elementOrder: [String] = []
let elementLimit = 4000

func elementId(pid: Int, _ el: AXUIElement) -> String {
    let h = Int(CFHash(el))
    for id in elementBuckets[h] ?? [] {
        if let entry = elements[id], entry.pid == pid, CFEqual(entry.element, el) { return id }
    }
    elementCounter += 1
    let id = "e\(elementCounter)"
    elements[id] = (pid, el)
    elementBuckets[h, default: []].append(id)
    elementOrder.append(id)
    if elementOrder.count > elementLimit {
        for old in elementOrder.prefix(elementOrder.count - elementLimit) {
            if let e = elements.removeValue(forKey: old) {
                let oh = Int(CFHash(e.element))
                elementBuckets[oh]?.removeAll { $0 == old }
                if elementBuckets[oh]?.isEmpty == true { elementBuckets.removeValue(forKey: oh) }
            }
        }
        elementOrder.removeFirst(elementOrder.count - elementLimit)
    }
    return id
}

func axValue<T>(_ el: AXUIElement, _ attr: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &value) == .success else { return nil }
    return value as? T
}

func axFrame(_ el: AXUIElement) -> CGRect? {
    var posRef: CFTypeRef?, sizeRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let pv = posRef, let sv = sizeRef else { return nil }
    var pos = CGPoint.zero, size = CGSize.zero
    AXValueGetValue(pv as! AXValue, .cgPoint, &pos)
    AXValueGetValue(sv as! AXValue, .cgSize, &size)
    return CGRect(origin: pos, size: size)
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else { return [] }
    return list
}

func shortText(_ value: Any?, _ limit: Int = 160) -> String? {
    var s: String?
    if let v = value as? String { s = v } else if let n = value as? NSNumber { s = n.stringValue }
    guard var t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
    if t.count > limit { t = String(t.prefix(limit)) + "…" }
    return t
}

let interactiveRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox",
    "AXPopUpButton", "AXMenuButton", "AXLink", "AXSlider", "AXTabGroup", "AXTab", "AXRow", "AXCell",
    "AXMenuItem", "AXDisclosureTriangle", "AXIncrementor", "AXSegmentedControl", "AXStaticText", "AXImage",
    "AXHeading", "AXSwitch", "AXToggle", "AXColorWell", "AXDateField",
]

/// The window server id of an accessibility window (private but stable API, used widely by window managers).
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError

/**
 * The accessibility window for a window server id. Windows are matched by id: several windows of one app often
 * share a frame (browser windows filling the screen), so the frame is only a fallback when ids are unavailable.
 * Without an id: the first window.
 */
func axWindowFor(app: AXUIElement, windowId: Int?) -> AXUIElement? {
    let windows: [AXUIElement] = axValue(app, kAXWindowsAttribute) ?? []
    guard let windowId else { return windows.first }
    var resolved = false
    for w in windows {
        var id: CGWindowID = 0
        if _AXUIElementGetWindow(w, &id) == .success {
            resolved = true
            if id == CGWindowID(windowId) { return w }
        }
    }
    if resolved { return nil } // ids work, and none is this window
    guard let target = windowFrame(CGWindowID(windowId)) else { return windows.first }
    return windows.min(by: { a, b in
        let fa = axFrame(a) ?? .zero, fb = axFrame(b) ?? .zero
        func d(_ f: CGRect) -> Double { abs(f.minX - target.minX) + abs(f.minY - target.minY) + abs(f.width - target.width) + abs(f.height - target.height) }
        return d(fa) < d(fb)
    })
}

func axFind(_ p: JSON) throws -> JSON {
    guard AXIsProcessTrusted() else {
        throw HelperError("ACCESSIBILITY_DENIED", "Accessibility access is off. Grant it to DeepSeek Harness in System Settings → Privacy & Security → Accessibility.")
    }
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    let query = (str(p["query"]) ?? "").lowercased()
    let role = str(p["role"])
    let interactiveOnly = bool(p["interactiveOnly"])
    let maxResults = max(1, min(500, int(p["max"]) ?? 60))
    let maxVisit = max(100, int(p["maxVisit"]) ?? 4000)
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 1.5)
    let root: AXUIElement
    if bool(p["includeMenuBar"]) {
        root = app
    } else if let id = int(p["windowId"]) {
        guard let w = axWindowFor(app: app, windowId: id) else { throw HelperError("WINDOW_NOT_FOUND", "window \(id) is not available to accessibility (closed, or on another Space)") }
        root = w
    } else {
        root = axWindowFor(app: app, windowId: nil) ?? app
    }
    // Browsers: make sure the page's tree exists, so controls inside the page can be found.
    if bool(p["web"]) { _ = ensureWebTree(app, pid: pid_t(pid)) { browserWebArea(root) } }

    var results: [JSON] = []
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var visited = 0
    while !queue.isEmpty, results.count < maxResults, visited < maxVisit {
        let (el, depth) = queue.removeFirst()
        visited += 1
        let r: String = axValue(el, kAXRoleAttribute) ?? ""
        let title = shortText(axValue(el, kAXTitleAttribute) as Any?)
        let value = shortText(axValue(el, kAXValueAttribute) as Any?)
        let desc = shortText(axValue(el, kAXDescriptionAttribute) as Any?)
        let ident = shortText(axValue(el, kAXIdentifierAttribute) as Any?)
        let placeholder = shortText(axValue(el, kAXPlaceholderValueAttribute) as Any?)
        let haystack = [title, value, desc, ident, placeholder, r].compactMap { $0?.lowercased() }
        var keep = true
        if !query.isEmpty { keep = haystack.contains { $0.contains(query) } }
        if let role, keep { keep = r.lowercased() == role.lowercased() || r.lowercased() == "ax" + role.lowercased() }
        if interactiveOnly, keep { keep = interactiveRoles.contains(r) && (title ?? value ?? desc ?? placeholder) != nil || ["AXTextField", "AXTextArea", "AXSearchField"].contains(r) }
        if keep, depth > 0 || root as AnyObject !== app as AnyObject, let frame = axFrame(el), frame.width > 0, frame.height > 0 {
            let id = elementId(pid: pid, el)
            var d: JSON = ["id": id, "role": r, "frame": rectJSON(frame)]
            if let title { d["title"] = title }
            if let value { d["value"] = value }
            if let desc { d["description"] = desc }
            if let placeholder { d["placeholder"] = placeholder }
            if let enabled: Bool = axValue(el, kAXEnabledAttribute), !enabled { d["enabled"] = false }
            if let focused: Bool = axValue(el, kAXFocusedAttribute), focused { d["focused"] = true }
            if (axValue(el, kAXSubroleAttribute) as String?) == "AXSecureTextField" { d["secure"] = true }
            if r == "AXLink", let url: URL = axValue(el, kAXURLAttribute) { d["url"] = url.absoluteString }
            let actions = axActions(el).filter { ["AXPress", "AXShowMenu", "AXConfirm", "AXIncrement", "AXDecrement", "AXPick", "AXOpen"].contains($0) }
            if !actions.isEmpty { d["actions"] = actions }
            results.append(d)
        }
        if depth < 40 {
            let children: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
            queue.append(contentsOf: children.map { ($0, depth + 1) })
        }
    }
    return ["elements": results, "truncated": results.count >= maxResults || visited >= maxVisit, "visited": visited]
}

func element(_ p: JSON) throws -> (Int, AXUIElement) {
    guard let id = str(p["element"]), let entry = elements[id] else {
        throw HelperError("ELEMENT_STALE", "element id is unknown or stale; call app_ax_find again")
    }
    // A control that has gone away (window closed, page changed) is stale even if its id is known.
    var roleRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(entry.element, kAXRoleAttribute as CFString, &roleRef) == .invalidUIElement {
        throw HelperError("ELEMENT_STALE", "element \(id) no longer exists; call app_ax_find again")
    }
    // An element belongs to the app it was found in; it can't be acted on under another app's grant.
    if let pid = int(p["pid"]), pid != entry.pid {
        throw HelperError("ELEMENT_OTHER_APP", "element \(id) belongs to another application; find it again with app_ax_find on this app")
    }
    return entry
}

/// For text views, a link is part of the text rather than its own element: read the character under the
/// point and report its link, if any.
func linkInText(_ el: AXUIElement, at point: CGPoint) -> String?? {
    var pt = point
    guard let pv = AXValueCreate(.cgPoint, &pt) else { return nil }
    var rangeRef: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(el, kAXRangeForPositionParameterizedAttribute as CFString, pv, &rangeRef) == .success,
          let rangeRef else { return nil }
    var attrRef: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(el, kAXAttributedStringForRangeParameterizedAttribute as CFString, rangeRef, &attrRef) == .success,
          let attributed = attrRef as? NSAttributedString, attributed.length > 0 else { return nil }
    let attrs = attributed.attributes(at: 0, effectiveRange: nil)
    // Some text views (TextEdit) expose no link attribute at all, only the styling: underlined text in a
    // blue link colour is treated as a link.
    let underlined = (attrs[NSAttributedString.Key("AXUnderline")] as? NSNumber)?.intValue ?? 0
    if underlined != 0, let raw = attrs[NSAttributedString.Key("AXForegroundColor")], CFGetTypeID(raw as CFTypeRef) == CGColor.typeID,
       let rgb = (raw as! CGColor).converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil)?.components, rgb.count >= 3,
       rgb[2] > 0.45, rgb[2] > rgb[0] + 0.15, rgb[2] >= rgb[1] {
        return .some(nil)
    }
    for (key, value) in attrs where key.rawValue == "AXLink" || key == .link || key.rawValue == "NSLink" {
        if let url = value as? URL { return .some(url.absoluteString) }
        if let s = value as? String { return .some(s) }
        if CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() {
            let link = value as! AXUIElement
            if let url: URL = axValue(link, kAXURLAttribute) { return .some(url.absoluteString) }
        }
        return .some(nil)
    }
    return nil
}

let editableRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"]

/// Inside a web page (as opposed to the browser's own address bar, tabs and toolbar).
func insideWebArea(_ el: AXUIElement) -> Bool {
    var cur: AXUIElement? = el
    for _ in 0..<40 {
        guard let c = cur else { return false }
        let role: String = axValue(c, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" { return true }
        if role == "AXWindow" || role == "AXApplication" { return false }
        cur = axValue(c, kAXParentAttribute)
    }
    return false
}

func labelOf(_ el: AXUIElement) -> JSON {
    var d: JSON = [:]
    if let t = shortText(axValue(el, kAXTitleAttribute) as Any?, 80) { d["title"] = t }
    if let t = shortText(axValue(el, kAXDescriptionAttribute) as Any?, 80) { d["description"] = t }
    if let t = shortText(axValue(el, kAXValueAttribute) as Any?, 80) { d["value"] = t }
    return d
}

let controlRoles: Set<String> = ["AXButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXLink", "AXCheckBox", "AXRadioButton"]

func describeElement(_ el: AXUIElement) -> JSON {
    var d: JSON = ["role": (axValue(el, kAXRoleAttribute) as String?) ?? ""]
    for (k, v) in labelOf(el) { d[k] = v }
    // Text or an icon inside a button: the button is what gets pressed.
    if !controlRoles.contains(d["role"] as? String ?? "") {
        var parent: AXUIElement? = axValue(el, kAXParentAttribute)
        for _ in 0..<3 {
            guard let p = parent else { break }
            let role = (axValue(p, kAXRoleAttribute) as String?) ?? ""
            if controlRoles.contains(role) {
                var c = labelOf(p)
                c["role"] = role
                d["control"] = c
                break
            }
            parent = axValue(p, kAXParentAttribute)
        }
    }
    if let sub: String = axValue(el, kAXSubroleAttribute) { d["subrole"] = sub }
    if let url: URL = axValue(el, kAXURLAttribute) { d["url"] = url.absoluteString }
    if insideWebArea(el) { d["inWebArea"] = true }
    // A link is often a static text inside an AXLink: look one or two levels up.
    var parent: AXUIElement? = axValue(el, kAXParentAttribute)
    for _ in 0..<2 {
        guard let p = parent else { break }
        if (axValue(p, kAXRoleAttribute) as String?) == "AXLink" {
            d["inLink"] = true
            if let url: URL = axValue(p, kAXURLAttribute) { d["url"] = url.absoluteString }
            break
        }
        parent = axValue(p, kAXParentAttribute)
    }
    if let f = axFrame(el) { d["frame"] = rectJSON(f) }
    return d
}

func axInfo(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    return describeElement(el)
}

/// The accessibility element at a global point (what a click there would hit).
/// AX hit-testing sometimes stops at a container — a sheet's split group, a dialog's group — instead of the
/// button under the point (TextEdit's "Delete / Save" sheet does this). Walk down to the deepest child whose
/// frame contains the point; among siblings the last one is drawn on top.
func deepestAt(_ start: AXUIElement, _ point: CGPoint) -> AXUIElement {
    var el = start
    for _ in 0..<16 {
        let children: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
        if children.isEmpty || children.count > 400 { break }
        guard let next = children.last(where: { axFrame($0).map { $0.width > 0 && $0.height > 0 && $0.contains(point) } ?? false }) else { break }
        el = next
    }
    return el
}

func elementAt(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    var hit: AXUIElement?
    let root: AXUIElement = int(p["pid"]).map { AXUIElementCreateApplication(pid_t($0)) } ?? AXUIElementCreateSystemWide()
    guard AXUIElementCopyElementAtPosition(root, Float(point.x), Float(point.y), &hit) == .success, let hit else { return ["found": false] }
    let el = deepestAt(hit, point)
    var d = describeElement(el)
    d["found"] = true
    if ["AXTextArea", "AXTextField", "AXStaticText"].contains(d["role"] as? String ?? ""), let link = linkInText(el, at: point) {
        d["inLink"] = true
        if let url = link { d["url"] = url }
    }
    return d
}

/// After a background click on a text box, give it keyboard focus too (posted clicks don't always do that).
func focusAt(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid_t(pid)), Float(point.x), Float(point.y), &el) == .success, let el,
          editableRoles.contains((axValue(el, kAXRoleAttribute) as String?) ?? "") else { return ["focused": false] }
    let err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    // A click in a text view that ignores background mouse events still puts the caret where it landed.
    var caret = false
    if bool(p["caret"]), let r = textRange(el, at: point) {
        var at = CFRange(location: r.location, length: 0)
        caret = AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, AXValueCreate(.cfRange, &at)!) == .success
    }
    return ["focused": err == .success, "caret": caret]
}

/// The character range of text under a screen point (AXRangeForPosition), for text views that support it.
func textRange(_ el: AXUIElement, at point: CGPoint) -> CFRange? {
    var pt = point
    guard let value = AXValueCreate(.cgPoint, &pt) else { return nil }
    var out: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(el, "AXRangeForPosition" as CFString, value, &out) == .success, let out,
          CFGetTypeID(out) == AXValueGetTypeID() else { return nil }
    var r = CFRange()
    return AXValueGetValue(out as! AXValue, .cfRange, &r) ? r : nil
}

/**
 * Select the text between two points of one text view through accessibility, in the background: what a drag
 * across text does, for text views that ignore mouse events posted to a window that is not in front.
 * Password fields are never touched. Returns selected: false when the points are not in the same text view.
 */
func selectText(_ p: JSON) throws -> JSON {
    guard let pid = int(p["pid"]), let from = p["from"] as? JSON, let to = p["to"] as? JSON else { throw HelperError("BAD_ARGS", "missing pid, from or to") }
    let a = try pointFrom(from), b = try pointFrom(to)
    let app = AXUIElementCreateApplication(pid_t(pid))
    var ea: AXUIElement?, eb: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(a.x), Float(a.y), &ea) == .success, let ea,
          AXUIElementCopyElementAtPosition(app, Float(b.x), Float(b.y), &eb) == .success, let eb, CFEqual(ea, eb) else { return ["selected": false] }
    let role = (axValue(ea, kAXRoleAttribute) as String?) ?? ""
    guard editableRoles.contains(role), role != "AXSecureTextField", let ra = textRange(ea, at: a), let rb = textRange(ea, at: b) else { return ["selected": false, "role": role] }
    let start = min(ra.location, rb.location)
    let end = max(ra.location + (rb.location >= ra.location ? 0 : ra.length), rb.location + (rb.location >= ra.location ? rb.length : 0))
    var sel = CFRange(location: start, length: max(0, end - start))
    AXUIElementSetAttributeValue(ea, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard AXUIElementSetAttributeValue(ea, kAXSelectedTextRangeAttribute as CFString, AXValueCreate(.cfRange, &sel)!) == .success else { return ["selected": false, "role": role] }
    return ["selected": true, "role": role, "length": sel.length]
}

/// Press the web control under a point through accessibility. A browser can drop mouse events posted to a
/// window that is not in front, so a click on a check box, radio button, button or link in a page is done
/// this way when the control supports it. Returns pressed: false when there is nothing of that kind there.
let pressableWebRoles: Set<String> = ["AXCheckBox", "AXRadioButton", "AXButton", "AXLink", "AXMenuItem", "AXDisclosureTriangle"]
func pressAt(_ p: JSON) throws -> JSON {
    let point = try pointFrom(p)
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid_t(pid)), Float(point.x), Float(point.y), &el) == .success, let el else {
        return ["pressed": false]
    }
    let role = (axValue(el, kAXRoleAttribute) as String?) ?? ""
    guard pressableWebRoles.contains(role) else { return ["pressed": false, "role": role] }
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String], list.contains(kAXPressAction as String) else {
        return ["pressed": false, "role": role]
    }
    return ["pressed": AXUIElementPerformAction(el, kAXPressAction as CFString) == .success, "role": role]
}

/// Screen rectangle of a run of characters inside a text element (where a word or link is).
func axTextBounds(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    var range = CFRange(location: int(p["location"]) ?? 0, length: max(1, int(p["length"]) ?? 1))
    guard let rv = AXValueCreate(.cfRange, &range) else { throw HelperError("AX_ACTION_FAILED", "bad range") }
    var bounds: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(el, kAXBoundsForRangeParameterizedAttribute as CFString, rv, &bounds) == .success, let bounds else {
        throw HelperError("AX_ACTION_FAILED", "this element cannot report text positions")
    }
    var r = CGRect.zero
    AXValueGetValue(bounds as! AXValue, .cgRect, &r)
    return ["frame": rectJSON(r)]
}

/// Seconds since the user last touched the keyboard, mouse or trackpad (hardware input only).
func userIdle() -> JSON {
    let any = CGEventType(rawValue: ~0)!
    let seconds = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: any)
    return ["seconds": seconds]
}

/// Whether the login session is locked or not on the console: no input or capture then.
func sessionState() -> JSON {
    guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else { return ["locked": false, "onConsole": true] }
    let locked = (dict["CGSSessionScreenIsLocked"] as? Bool) ?? ((dict["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false)
    let onConsole = (dict[kCGSessionOnConsoleKey as String] as? Bool) ?? true
    return ["locked": locked, "onConsole": onConsole]
}

/// The page a browser window shows: the URL of its web area, else the address bar's text.
/** The address of the page a browser window shows, read from its web area (or else its address field). */
func findPageURL(_ window: AXUIElement) -> JSON? {
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var visited = 0
    var address: String?
    while !queue.isEmpty, visited < 3000 {
        let (el, depth) = queue.removeFirst()
        visited += 1
        let role: String = axValue(el, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" {
            if let url: URL = axValue(el, kAXURLAttribute) { return ["found": true, "url": url.absoluteString, "source": "page"] }
        }
        if address == nil, role == "AXTextField" || role == "AXComboBox" {
            let label = [(axValue(el, kAXDescriptionAttribute) as String?), (axValue(el, kAXTitleAttribute) as String?), (axValue(el, kAXIdentifierAttribute) as String?)]
                .compactMap { $0?.lowercased() }.joined(separator: " ")
            if label.contains("address") || label.contains("smart search") || label.contains("url") || label.contains("地址") || label.contains("location") {
                address = axValue(el, kAXValueAttribute) as String?
            }
        }
        if depth < 16 { queue.append(contentsOf: ((axValue(el, kAXChildrenAttribute) as [AXUIElement]?) ?? []).map { ($0, depth + 1) }) }
    }
    if let address, !address.isEmpty { return ["found": true, "url": address, "source": "address"] }
    return nil
}

func pageURL(_ p: JSON) throws -> JSON {
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 1.5)
    let focusedWindow: AXUIElement? = axValue(app, kAXFocusedWindowAttribute)
    guard let window = int(p["windowId"]) != nil ? axWindowFor(app: app, windowId: int(p["windowId"])) : (focusedWindow ?? axWindowFor(app: app, windowId: nil)) else {
        return ["found": false]
    }
    return ensureWebTree(app, pid: pid_t(pid)) { findPageURL(window) } ?? ["found": false]
}

// MARK: - Browsers: reading the page, tabs, opening a URL

var webTreeRequested = Set<pid_t>()
let webTreeLock = NSLock()

/**
 * Some browsers and web-based desktop apps build the accessibility tree of their pages only when an assistive
 * app asks: some answer AXManualAccessibility, others AXEnhancedUserInterface (which may report an error yet
 * turns the tree on, about a second later). When `find` finds nothing, ask once per process and wait for it.
 */
func ensureWebTree<T>(_ app: AXUIElement, pid: pid_t, _ find: () -> T?) -> T? {
    if let found = find() { return found }
    webTreeLock.lock()
    let first = webTreeRequested.insert(pid).inserted
    webTreeLock.unlock()
    guard first else { return nil }
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    for _ in 0..<30 {
        usleep(100_000)
        if let found = find() { return found }
    }
    return nil
}

func browserWindow(_ p: JSON) throws -> (AXUIElement, AXUIElement, pid_t) {
    guard AXIsProcessTrusted() else {
        throw HelperError("ACCESSIBILITY_DENIED", "Accessibility access is off. Grant it to DeepSeek Harness in System Settings → Privacy & Security → Accessibility.")
    }
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 2.0)
    let focusedWindow: AXUIElement? = axValue(app, kAXFocusedWindowAttribute)
    guard let window = int(p["windowId"]) != nil ? axWindowFor(app: app, windowId: int(p["windowId"])) : (focusedWindow ?? axWindowFor(app: app, windowId: nil)) else {
        throw HelperError("NO_WINDOW", "the browser has no open window")
    }
    return (app, window, pid_t(pid))
}

/**
 * The window's tabs, outside the page: tab buttons (subrole AXTabButton, which some browsers keep in the toolbar),
 * or else the first tab group whose children are tabs.
 */
func browserTabs(_ window: AXUIElement) -> [AXUIElement] {
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var visited = 0
    var buttons: [AXUIElement] = []
    var strip: [AXUIElement] = []
    while !queue.isEmpty, visited < 1500 {
        let (el, depth) = queue.removeFirst()
        visited += 1
        let role: String = axValue(el, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" { continue }
        if (axValue(el, kAXSubroleAttribute) as String?) == "AXTabButton" { buttons.append(el); continue }
        if role == "AXTabGroup", strip.isEmpty {
            let kids: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
            strip = kids.filter { ["AXRadioButton", "AXTab"].contains((axValue($0, kAXRoleAttribute) as String?) ?? "") }
        }
        if depth < 9 { queue.append(contentsOf: ((axValue(el, kAXChildrenAttribute) as [AXUIElement]?) ?? []).map { ($0, depth + 1) }) }
    }
    return buttons.isEmpty ? strip : buttons
}

func tabSelected(_ tab: AXUIElement) -> Bool {
    if let v: NSNumber = axValue(tab, kAXValueAttribute), v.intValue == 1 { return true }
    if let s: Bool = axValue(tab, kAXSelectedAttribute), s { return true }
    return false
}

/** A tab's title: its own title or description, or the text inside the tab button. */
func tabTitle(_ tab: AXUIElement) -> String {
    if let t = shortText(axValue(tab, kAXTitleAttribute) as Any?, 120) ?? shortText(axValue(tab, kAXDescriptionAttribute) as Any?, 120) { return t }
    for kid in (axValue(tab, kAXChildrenAttribute) as [AXUIElement]?) ?? [] where (axValue(kid, kAXRoleAttribute) as String?) == "AXStaticText" {
        if let t = shortText(axValue(kid, kAXValueAttribute) as Any?, 120) { return t }
    }
    return ""
}

/** The page shown in the window: the outermost web area. */
func browserWebArea(_ window: AXUIElement) -> AXUIElement? {
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var visited = 0
    while !queue.isEmpty, visited < 4000 {
        let (el, depth) = queue.removeFirst()
        visited += 1
        if (axValue(el, kAXRoleAttribute) as String?) == "AXWebArea" { return el }
        if depth < 16 { queue.append(contentsOf: ((axValue(el, kAXChildrenAttribute) as [AXUIElement]?) ?? []).map { ($0, depth + 1) }) }
    }
    return nil
}

/**
 * The page as text in reading order: headings marked with #, links as [text](url), form controls in brackets,
 * table rows with | between cells. Password fields never show their value.
 */
final class PageText {
    var out = ""
    var visited = 0
    var truncated = false
    let limit: Int
    init(limit: Int) { self.limit = limit }

    func add(_ s: String) {
        guard !truncated, !s.isEmpty else { return }
        if out.count + s.count > limit {
            out += String(s.prefix(max(0, limit - out.count)))
            truncated = true
        } else {
            out += s
        }
    }
    func line() { if !out.isEmpty, !out.hasSuffix("\n") { add("\n") } }
    func clean(_ s: String?) -> String { (s ?? "").replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces) }

    /** All the text inside an element (a heading's or a link's words). */
    func inner(_ el: AXUIElement, _ depth: Int = 0) -> String {
        if depth > 12 { return "" }
        let role: String = axValue(el, kAXRoleAttribute) ?? ""
        if role == "AXStaticText" { return clean(axValue(el, kAXValueAttribute) as String?) }
        if role == "AXImage" { return clean(axValue(el, kAXDescriptionAttribute) as String?) }
        let kids: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
        return kids.map { inner($0, depth + 1) }.filter { !$0.isEmpty }.joined(separator: " ")
    }

    func label(_ el: AXUIElement) -> String {
        let t = clean(axValue(el, kAXTitleAttribute) as String?)
        if !t.isEmpty { return t }
        let d = clean(axValue(el, kAXDescriptionAttribute) as String?)
        if !d.isEmpty { return d }
        let i = inner(el)
        if !i.isEmpty { return i }
        return clean(axValue(el, kAXPlaceholderValueAttribute) as String?)
    }

    func walk(_ el: AXUIElement, _ depth: Int) {
        if truncated || visited > 30000 || depth > 80 { return }
        visited += 1
        let role: String = axValue(el, kAXRoleAttribute) ?? ""
        let subrole: String = axValue(el, kAXSubroleAttribute) ?? ""
        switch role {
        case "AXStaticText":
            let v = clean(axValue(el, kAXValueAttribute) as String?)
            if !v.isEmpty { add(out.isEmpty || out.hasSuffix("\n") || out.hasSuffix(" ") ? v : " \(v)") }
            return
        case "AXHeading":
            let level = (axValue(el, kAXValueAttribute) as NSNumber?)?.intValue ?? 2
            let text = label(el)
            if !text.isEmpty { line(); add("\(String(repeating: "#", count: max(1, min(6, level)))) \(text)\n") }
            return
        case "AXLink":
            let text = label(el)
            let url = (axValue(el, kAXURLAttribute) as URL?)?.absoluteString ?? ""
            if !text.isEmpty || !url.isEmpty { add(" [\(text.isEmpty ? "link" : text)](\(url)) ") }
            return
        case "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField":
            let name = label(el)
            if subrole == "AXSecureTextField" {
                add(" [password field\(name.isEmpty ? "" : " “\(name)”")] ")
            } else {
                let v = shortText(axValue(el, kAXValueAttribute) as Any?, 200) ?? ""
                add(" [field\(name.isEmpty ? "" : " “\(name)”")\(v.isEmpty ? "" : ": \(clean(v))")] ")
            }
            return
        case "AXButton", "AXPopUpButton", "AXMenuButton":
            let name = label(el)
            if !name.isEmpty { add(" [button: \(name)] ") }
            return
        case "AXCheckBox", "AXRadioButton":
            let on = (axValue(el, kAXValueAttribute) as NSNumber?)?.intValue == 1
            add(" [\(role == "AXCheckBox" ? "checkbox" : "option") \(on ? "☑" : "☐") \(label(el))] ")
            return
        case "AXImage":
            let d = clean(axValue(el, kAXDescriptionAttribute) as String?)
            if !d.isEmpty { add(" [image: \(d)] ") }
            return
        case "AXColumn":
            return // the same cells as the rows
        case "AXTable", "AXOutline":
            let rows: [AXUIElement] = axValue(el, kAXRowsAttribute) ?? []
            if !rows.isEmpty {
                line()
                for r in rows { walk(r, depth + 1) }
                line()
                return
            }
        case "AXRow":
            line()
            let cells: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
            add("| " + cells.map { label($0) }.joined(separator: " | ") + " |")
            line()
            return
        default:
            break
        }
        let kids: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
        let block = ["AXGroup", "AXList", "AXParagraph", "AXTable", "AXWebArea", "AXSection", "AXArticle"].contains(role) || subrole == "AXDocumentArticle"
        for k in kids { walk(k, depth + 1) }
        if block || role == "AXListItem" || subrole.hasPrefix("AXLandmark") { line() }
    }
}

func browserPage(_ p: JSON) throws -> JSON {
    let (app, window, pid) = try browserWindow(p)
    let tabs = browserTabs(window)
    var out: JSON = [
        "windowTitle": shortText(axValue(window, kAXTitleAttribute) as Any?, 200) ?? "",
        "tabs": tabs.map { ["title": tabTitle($0), "selected": tabSelected($0)] as JSON },
    ]
    guard let web = ensureWebTree(app, pid: pid, { browserWebArea(window) }) else { out["found"] = false; return out }
    out["found"] = true
    if let url: URL = axValue(web, kAXURLAttribute) { out["url"] = url.absoluteString }
    out["title"] = shortText(axValue(web, kAXTitleAttribute) as Any?, 200) ?? shortText(axValue(web, kAXDescriptionAttribute) as Any?, 200) ?? ""
    if !bool(p["textOnly"]) {
        let reader = PageText(limit: max(1000, min(200_000, int(p["limit"]) ?? 20_000)))
        reader.walk(web, 0)
        out["text"] = reader.out
        out["truncated"] = reader.truncated
    }
    return out
}

func browserTab(_ p: JSON) throws -> JSON {
    let (_, window, _) = try browserWindow(p)
    guard let index = int(p["index"]) else { throw HelperError("BAD_ARGS", "missing index") }
    let tabs = browserTabs(window)
    guard index >= 1, index <= tabs.count else { throw HelperError("TAB_NOT_FOUND", "the window has \(tabs.count) tab(s); there is no tab \(index)") }
    let err = AXUIElementPerformAction(tabs[index - 1], kAXPressAction as CFString)
    guard err == .success else { throw HelperError("AX_ACTION_FAILED", "switching tabs failed (AXError \(err.rawValue))") }
    usleep(250_000)
    return ["title": tabTitle(tabs[index - 1]), "count": tabs.count]
}

/** An app's icon as a small PNG (base64), for the settings page's lists. */
func appIcon(_ p: JSON) throws -> JSON {
    guard let path = str(p["path"]), path.hasSuffix(".app") || path.hasSuffix(".app/"), FileManager.default.fileExists(atPath: path) else {
        throw HelperError("BAD_ARGS", "not an app bundle")
    }
    let side = CGFloat(max(16, min(256, int(p["size"]) ?? 64)))
    let icon = NSWorkspace.shared.icon(forFile: path)
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(side), pixelsHigh: Int(side), bitsPerSample: 8,
                                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
        throw HelperError("EVENT_FAILED", "could not draw the icon")
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    icon.draw(in: NSRect(x: 0, y: 0, width: side, height: side), from: .zero, operation: .copy, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else { throw HelperError("EVENT_FAILED", "could not encode the icon") }
    return ["data": png.base64EncodedString(), "mimeType": "image/png"]
}

/** The browser's own address field (in its toolbar, never inside the page). */
func addressField(_ window: AXUIElement) -> AXUIElement? {
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var visited = 0
    while !queue.isEmpty, visited < 2000 {
        let (el, depth) = queue.removeFirst()
        visited += 1
        let role: String = axValue(el, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" { continue }
        if role == "AXTextField" || role == "AXComboBox" {
            let label = [(axValue(el, kAXDescriptionAttribute) as String?), (axValue(el, kAXTitleAttribute) as String?), (axValue(el, kAXIdentifierAttribute) as String?)]
                .compactMap { $0?.lowercased() }.joined(separator: " ")
            if label.contains("address") || label.contains("smart search") || label.contains("url") || label.contains("地址") || label.contains("location") { return el }
        }
        if depth < 14 { queue.append(contentsOf: ((axValue(el, kAXChildrenAttribute) as [AXUIElement]?) ?? []).map { ($0, depth + 1) }) }
    }
    return nil
}

/** The tabs of a browser window: how many, and which one is shown (from 1; 0 when no tab says so). */
func tabState(_ p: JSON) throws -> JSON {
    let (_, window, _) = try browserWindow(p)
    let tabs = browserTabs(window)
    let selected = tabs.firstIndex(where: tabSelected).map { $0 + 1 } ?? 0
    return ["count": tabs.count, "selected": selected, "titles": tabs.map(tabTitle)]
}

/**
 * Close one tab of a browser window, in the background, through the tab's own close control: an action named
 * "close tab" on the tab, or a Close button inside it. With `title`, the tab must still have that title, so a
 * tab that changed since it was looked at is left open.
 */
func closeTab(_ p: JSON) throws -> JSON {
    let (_, window, _) = try browserWindow(p)
    guard let index = int(p["index"]) else { throw HelperError("BAD_ARGS", "missing index") }
    let tabs = browserTabs(window)
    guard index >= 1, index <= tabs.count else { throw HelperError("TAB_NOT_FOUND", "the window has \(tabs.count) tab(s); there is no tab \(index)") }
    let tab = tabs[index - 1]
    if let title = str(p["title"]), tabTitle(tab) != title { throw HelperError("TAB_CHANGED", "tab \(index) is no longer the tab that was opened") }
    var names: CFArray?
    AXUIElementCopyActionNames(tab, &names)
    if let action = ((names as? [String]) ?? []).first(where: { $0.lowercased().contains("close tab") || $0.contains("关闭标签") }),
       AXUIElementPerformAction(tab, action as CFString) == .success {
        return ["closed": true, "count": tabs.count - 1]
    }
    for kid in (axValue(tab, kAXChildrenAttribute) as [AXUIElement]?) ?? [] where (axValue(kid, kAXRoleAttribute) as String?) == "AXButton" {
        let label = [(axValue(kid, kAXTitleAttribute) as String?), (axValue(kid, kAXDescriptionAttribute) as String?)].compactMap { $0?.lowercased() }.joined(separator: " ")
        if label.contains("close") || label.contains("关闭"), AXUIElementPerformAction(kid, kAXPressAction as CFString) == .success {
            return ["closed": true, "count": tabs.count - 1]
        }
    }
    throw HelperError("NO_CLOSE_CONTROL", "the tab has no close control")
}

/**
 * Open a web address in the tab a browser window shows, through the window's address field, in the background:
 * the field takes the address and confirms it (AXConfirm), or else gets Return. Return is sent only when the
 * address field holds the app's keyboard focus, so it can never reach a form in the page; otherwise the field
 * gets its old text back and the call fails, and the caller opens a new tab instead.
 */
func navigateTab(_ p: JSON) throws -> JSON {
    let (app, window, pid) = try browserWindow(p)
    guard let raw = str(p["url"]), let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
        throw HelperError("BAD_ARGS", "only http and https addresses can be opened")
    }
    guard let field = addressField(window) else { throw HelperError("NO_ADDRESS_FIELD", "the window has no address field") }
    let before: String = axValue(field, kAXValueAttribute) ?? ""
    AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, url.absoluteString as CFString) == .success else {
        throw HelperError("AX_ACTION_FAILED", "the address field did not take the address")
    }
    usleep(60_000)
    var names: CFArray?
    AXUIElementCopyActionNames(field, &names)
    if ((names as? [String]) ?? []).contains("AXConfirm"), AXUIElementPerformAction(field, "AXConfirm" as CFString) == .success {
        return ["navigated": true, "via": "confirm"]
    }
    let focused: AXUIElement? = axValue(app, kAXFocusedUIElementAttribute)
    guard let focused, CFEqual(focused, field) else {
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, before as CFString)
        throw HelperError("NOT_FOCUSED", "the address field did not take keyboard focus")
    }
    try postKey(36, [], down: true, pid: pid)
    usleep(20_000)
    try postKey(36, [], down: false, pid: pid)
    return ["navigated": true, "via": "return"]
}

/** Open a web address in a browser, without bringing it forward. Browsers open it in a new tab. */
func openURL(_ p: JSON) throws -> JSON {
    guard let raw = str(p["url"]), let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
        throw HelperError("BAD_ARGS", "only http and https addresses can be opened")
    }
    guard let bundleId = str(p["bundleId"]), let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
        throw HelperError("APP_NOT_FOUND", "browser not found")
    }
    let activate = bool(p["activate"])
    let before = NSWorkspace.shared.frontmostApplication
    let config = NSWorkspace.OpenConfiguration()
    config.activates = activate
    let browser: NSRunningApplication = try blocking {
        try await NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: config)
    }
    // Some browsers come forward on their own: give the user back the app they were using.
    var restored = false
    if !activate, let before, before.processIdentifier != browser.processIdentifier {
        for _ in 0..<15 {
            usleep(100_000)
            if NSWorkspace.shared.frontmostApplication?.processIdentifier == browser.processIdentifier {
                _ = onMain { before.activate(options: []) }
                restored = true
                break
            }
        }
    }
    return ["opened": true, "restoredFocus": restored]
}

func axPress(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    let action = str(p["action"]) ?? "AXPress"
    let err = AXUIElementPerformAction(el, action as CFString)
    guard err == .success else { throw HelperError("AX_ACTION_FAILED", "\(action) failed (AXError \(err.rawValue))") }
    return ["dispatched": true]
}

func axFrameOf(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    guard let frame = axFrame(el) else { throw HelperError("ELEMENT_STALE", "element has no frame") }
    return ["frame": rectJSON(frame)]
}

/// Where keyboard input for an app goes right now: its focused window and element. Lets the host tell the
/// model whether typed text reached a document or, say, a modal Open panel.
func focused(_ p: JSON) throws -> JSON {
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    guard AXIsProcessTrusted() else { return ["unknown": true] }
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 1)
    var out: JSON = [:]
    let window: AXUIElement? = axValue(app, kAXFocusedWindowAttribute)
    if let window {
        out["windowTitle"] = (axValue(window, kAXTitleAttribute) as String?) ?? ""
        out["windowRole"] = (axValue(window, kAXRoleAttribute) as String?) ?? ""
        out["windowSubrole"] = (axValue(window, kAXSubroleAttribute) as String?) ?? ""
        let modal: Bool? = axValue(window, kAXModalAttribute)
        if modal == true { out["modal"] = true }
        let sheets = ((axValue(window, kAXChildrenAttribute) as [AXUIElement]?) ?? []).filter { (axValue($0, kAXRoleAttribute) as String?) == "AXSheet" }
        if !sheets.isEmpty { out["sheet"] = true }
    }
    if let el: AXUIElement = axValue(app, kAXFocusedUIElementAttribute) {
        if let f = axFrame(el) { out["frame"] = rectJSON(f) }
        if (axValue(el, kAXSubroleAttribute) as String?) == "AXSecureTextField" || (axValue(el, kAXRoleAttribute) as String?) == "AXSecureTextField" { out["secure"] = true }
        var range: CFTypeRef?
        if AXUIElementCopyAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, &range) == .success, let range {
            var bounds: CFTypeRef?
            if AXUIElementCopyParameterizedAttributeValue(el, kAXBoundsForRangeParameterizedAttribute as CFString, range, &bounds) == .success, let bounds {
                var r = CGRect.zero
                if AXValueGetValue(bounds as! AXValue, .cgRect, &r), r.height > 0 { out["caret"] = rectJSON(r) }
            }
        }
        out["role"] = (axValue(el, kAXRoleAttribute) as String?) ?? ""
        if let d = shortText(axValue(el, kAXDescriptionAttribute) as Any?) { out["description"] = d }
        if insideWebArea(el) { out["inWebArea"] = true }
        if let i = shortText(axValue(el, kAXIdentifierAttribute) as Any?) { out["identifier"] = i }
        if let t = shortText(axValue(el, kAXTitleAttribute) as Any?) ?? shortText(axValue(el, kAXDescriptionAttribute) as Any?) ?? shortText(axValue(el, kAXPlaceholderValueAttribute) as Any?) { out["title"] = t }
        if let v = shortText(axValue(el, kAXValueAttribute) as Any?, 80) { out["value"] = v }
    }
    return out
}

func axFocus(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    let err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard err == .success else { throw HelperError("AX_ACTION_FAILED", "focusing the element failed (AXError \(err.rawValue))") }
    return ["dispatched": true]
}

func axSetValue(_ p: JSON) throws -> JSON {
    let (_, el) = try element(p)
    guard let text = str(p["text"]) else { throw HelperError("BAD_ARGS", "missing text") }
    AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    let err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFString)
    guard err == .success else { throw HelperError("AX_ACTION_FAILED", "setting the value failed (AXError \(err.rawValue))") }
    return ["dispatched": true]
}

func normalizeMenuTitle(_ s: String) -> String {
    s.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces)
}

func menu(_ p: JSON) throws -> JSON {
    guard AXIsProcessTrusted() else { throw HelperError("ACCESSIBILITY_DENIED", "Accessibility access is off.") }
    guard let pid = int(p["pid"]) else { throw HelperError("BAD_ARGS", "missing pid") }
    let path = (p["path"] as? [String]) ?? []
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 2)
    guard let bar: AXUIElement = axValue(app, kAXMenuBarAttribute) else { throw HelperError("MENU_NOT_FOUND", "application has no menu bar") }
    func items(of el: AXUIElement) -> [AXUIElement] {
        let children: [AXUIElement] = axValue(el, kAXChildrenAttribute) ?? []
        // Menu bar items and menu items hold their entries inside one AXMenu child.
        if children.count == 1, (axValue(children[0], kAXRoleAttribute) as String?) == "AXMenu" {
            return axValue(children[0], kAXChildrenAttribute) ?? []
        }
        return children
    }
    func describe(_ list: [AXUIElement]) -> [JSON] {
        list.compactMap { el in
            guard let title: String = axValue(el, kAXTitleAttribute), !title.isEmpty else { return nil }
            var d: JSON = ["title": title]
            if let enabled: Bool = axValue(el, kAXEnabledAttribute), !enabled { d["enabled"] = false }
            if !(items(of: el)).isEmpty { d["submenu"] = true }
            return d
        }
    }
    if bool(p["visualize"]), let first = path.first,
       let item = items(of: bar).first(where: { normalizeMenuTitle((axValue($0, kAXTitleAttribute) as String?) ?? "") == normalizeMenuTitle(first) }),
       let frame = axFrame(item), frame.width > 0 {
        let label = str(p["label"]) ?? path.joined(separator: " → ")
        visualize(CGPoint(x: frame.midX, y: frame.midY), kind: "click", text: label, highlightFrame: frame)
    }
    var current = bar
    for (i, step) in path.enumerated() {
        let options = items(of: current)
        guard let next = options.first(where: { normalizeMenuTitle((axValue($0, kAXTitleAttribute) as String?) ?? "") == normalizeMenuTitle(step) }) else {
            let titles = describe(options).compactMap { $0["title"] as? String }.joined(separator: ", ")
            throw HelperError("MENU_NOT_FOUND", "no menu item \"\(step)\" at level \(i + 1); available: \(titles)")
        }
        current = next
    }
    let children = items(of: current)
    if path.isEmpty || !children.isEmpty {
        return ["pressed": false, "items": describe(path.isEmpty ? items(of: bar) : children)]
    }
    let err = AXUIElementPerformAction(current, kAXPressAction as CFString)
    guard err == .success else { throw HelperError("AX_ACTION_FAILED", "pressing the menu item failed (AXError \(err.rawValue))") }
    return ["pressed": true]
}

/// Bring one window of an app to the front so the user can watch it being operated.
func raiseWindow(_ p: JSON) throws -> JSON {
    let running = try runningApp(p)
    if running.isHidden { running.unhide() }
    let app = AXUIElementCreateApplication(running.processIdentifier)
    AXUIElementSetMessagingTimeout(app, 1)
    if let window = axWindowFor(app: app, windowId: int(p["windowId"])) {
        if let minimized: Bool = axValue(window, kAXMinimizedAttribute), minimized {
            AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        }
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    }
    _ = onMain { running.activate(options: []) }
    usleep(120_000)
    return ["dispatched": true]
}

func bringToCurrentSpace(_ p: JSON) throws -> JSON {
    let running = try runningApp(p)
    if running.isHidden { running.unhide() }
    let app = AXUIElementCreateApplication(running.processIdentifier)
    let windows: [AXUIElement] = axValue(app, kAXWindowsAttribute) ?? []
    for w in windows {
        if let minimized: Bool = axValue(w, kAXMinimizedAttribute), minimized {
            AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        }
    }
    if let main = windows.first { AXUIElementPerformAction(main, kAXRaiseAction as CFString) }
    _ = onMain { running.activate(options: [.activateAllWindows]) }
    usleep(300_000)
    return ["dispatched": true, "windows": windowsFor(pid: running.processIdentifier).count]
}

// MARK: - Clipboard

func clipboardRead() -> JSON {
    let text = NSPasteboard.general.string(forType: .string)
    return ["text": text as Any? ?? NSNull(), "types": (NSPasteboard.general.types ?? []).map { $0.rawValue }.prefix(20).map { $0 }]
}

func clipboardWrite(_ p: JSON) throws -> JSON {
    guard let text = str(p["text"]) else { throw HelperError("BAD_ARGS", "missing text") }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    return ["written": text.count]
}

// MARK: - Permissions

func permissions(_ p: JSON) -> JSON {
    // prompt: true asks for both; "accessibility" or "screen" asks for one. Asking puts the app back in the
    // list in System Settings (after a reset it is gone from it), so the user only has to switch it on.
    let prompt = str(p["prompt"]) ?? (bool(p["prompt"]) ? "all" : "")
    if prompt == "all" || prompt == "accessibility" {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
    }
    if prompt == "all" || prompt == "screen" { _ = CGRequestScreenCaptureAccess() }
    if let open = str(p["open"]) {
        let anchor = open == "screen" ? "Privacy_ScreenCapture" : "Privacy_Accessibility"
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") {
            onMain { _ = NSWorkspace.shared.open(url) }
        }
    }
    return ["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess()]
}

// MARK: - Live view: visual language
//
// Everything the user sees while the agent works: a breathing edge glow, the DSH window morphing into a
// floating chat card, a start toast, an arrow cursor with a name tag, control highlights and an
// "observe" sweep. All windows are click-through except the card, and hidden from screen capture so the
// agent never sees its own chrome.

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

/// The accessibility element under a global point, for highlighting what a coordinate click will hit.
func elementFrame(at point: CGPoint) -> CGRect? {
    let system = AXUIElementCreateSystemWide()
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &el) == .success, let el,
          let frame = axFrame(deepestAt(el, point)), frame.width > 4, frame.height > 4, frame.width < 700, frame.height < 420 else { return nil }
    return frame
}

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

// MARK: Full-screen control: strong glow + Esc to stop

var escMonitor: Any?

func showOverlay(_ p: JSON) -> JSON {
    let show = bool(p["show"])
    onMain {
        if let m = escMonitor { NSEvent.removeMonitor(m); escMonitor = nil }
        // Full control turns the glow up; leaving it falls back to the live view's soft glow, if any.
        glow.set(show ? 2 : ((card?.panel.isVisible ?? false) ? 1 : 0))
        guard show else { return }
        escMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { event in
            guard event.keyCode == 53 else { return }
            if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == syntheticMarker { return }
            cancelInput()
            send(["event": "abort", "reason": "escape"])
            glow.set((card?.panel.isVisible ?? false) ? 1 : 0)
            if let m = escMonitor { NSEvent.removeMonitor(m); escMonitor = nil }
        }
    }
    return ["shown": show]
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
    case "permissions": return permissions(p)
    case "listApps": return listApps(p)
    case "resolveApp": return try resolveApp(p)
    case "openApp": return try openApp(p)
    case "focusApp": return try focusApp(p)
    case "frontmost": return frontmost()
    case "listWindows": return ["windows": windowsFor(pid: int(p["pid"]).map { pid_t($0) })]
    case "windowFrame":
        guard let id = int(p["windowId"]), let f = windowFrame(CGWindowID(id)) else { throw HelperError("WINDOW_NOT_FOUND", "window not found") }
        return ["frame": rectJSON(f)]
    case "displays": return ["displays": displays()]
    case "captureWindow": return try captureWindow(p)
    case "captureDisplay": return try captureDisplay(p)
    case "click": return try doClick(p)
    case "move": return try doMove(p)
    case "mouseDown": return try doButton(p, down: true)
    case "mouseUp": return try doButton(p, down: false)
    case "drag": return try doDrag(p)
    case "scroll": return try doScroll(p)
    case "type": return try doType(p)
    case "key": return try doKey(p)
    case "keyDown": return try doKeyToggle(p, down: true)
    case "keyUp": return try doKeyToggle(p, down: false)
    case "cursor":
        let loc = CGEvent(source: nil)?.location ?? .zero
        return ["x": loc.x, "y": loc.y]
    case "axFind": return try axFind(p)
    case "axPress": return try axPress(p)
    case "axFrame": return try axFrameOf(p)
    case "axSetValue": return try axSetValue(p)
    case "axFocus": return try axFocus(p)
    case "axInfo": return try axInfo(p)
    case "elementAt": return try elementAt(p)
    case "focusAt": return try focusAt(p)
    case "pressAt": return try pressAt(p)
    case "selectText": return try selectText(p)
    case "pageURL": return try pageURL(p)
    case "browserPage": return try browserPage(p)
    case "browserTab": return try browserTab(p)
    case "openURL": return try openURL(p)
    case "tabState": return try tabState(p)
    case "navigateTab": return try navigateTab(p)
    case "closeTab": return try closeTab(p)
    case "appIcon": return try appIcon(p)
    case "axTextBounds": return try axTextBounds(p)
    case "session": return sessionState()
    case "userIdle": return userIdle()
    case "focused": return try focused(p)
    case "mini": return mini(p)
    case "ghost": return try ghost(p)
    case "appVisibility": return try appVisibility(p)
    case "liveEnter": return liveEnter(p)
    case "raiseWindow": return try raiseWindow(p)
    case "liveExit": return liveExit(p)
    case "effect": return try effect(p)
    case "windowAt": return try windowAt(p)
    case "menu": return try menu(p)
    case "bringToCurrentSpace": return try bringToCurrentSpace(p)
    case "clipboardRead": return clipboardRead()
    case "clipboardWrite": return try clipboardWrite(p)
    case "overlay": return showOverlay(p)
    default: throw HelperError("UNKNOWN_METHOD", "unknown method \(method)")
    }
}

let requestQueue = DispatchQueue(label: "cu-helper.requests")

func readLoop() {
    while let line = readLine(strippingNewline: true) {
        guard !line.isEmpty, let data = line.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? JSON else { continue }
        let id = msg["id"] ?? NSNull()
        let method = str(msg["method"]) ?? ""
        let params = (msg["params"] as? JSON) ?? [:]
        if method == "cancelInput" {
            cancelInput()
            send(["id": id, "ok": true, "result": ["cancelled": true]])
            continue
        }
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
    // The host closed stdin: it is gone, so leave too — but never leave DSH hidden behind us.
    cancelInput()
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
