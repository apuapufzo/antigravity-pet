import Cocoa
import ApplicationServices

// 原生 macOS 窗口追踪与宿主激活辅助工具
// 功能：
// 1. 定期并响应前后台切换事件，向 stdout 输出 Antigravity.app / Antigravity IDE.app 的窗口坐标与可见状态（NDJSON）
// 2. 从 stdin 接收控制指令（如激活/唤起指定 Bundle ID 的宿主应用窗口）

let targetBundleIds = [
    "com.google.antigravity": "antigravity",
    "com.google.antigravity-ide": "antigravity-ide"
]

struct WindowFramePayload: Codable {
    let bundleId: String
    let client: String
    let frontmost: Bool
    let visible: Bool
    let minimized: Bool
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct SnapshotPayload: Codable {
    let accessibilityGranted: Bool
    let frontmostBundleId: String
    let windows: [WindowFramePayload]
}

struct StdinCommand: Codable {
    let cmd: String
    let bundleId: String?
    let reopen: Bool?
}

/// 通过 CGWindowListCopyWindowInfo 获取指定 PID 的主窗口边界（无需辅助功能即可读取可见窗口）
func findWindowBoundsViaCG(pid: pid_t) -> CGRect? {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    var bestRect: CGRect?
    var bestArea: CGFloat = 0

    for item in infoList {
        guard let ownerPid = item[kCGWindowOwnerPID as String] as? pid_t, ownerPid == pid else {
            continue
        }
        let layer = item[kCGWindowLayer as String] as? Int ?? -1
        if layer != 0 { continue }
        guard let boundsDict = item[kCGWindowBounds as String] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else {
            continue
        }
        // 过滤极小的弹出面板或辅助工具条
        if rect.width < 320 || rect.height < 240 { continue }
        let area = rect.width * rect.height
        if area > bestArea {
            bestArea = area
            bestRect = rect
        }
    }
    return bestRect
}

/// 通过 AXUIElement 精准读取焦点/主窗口边界与最小化状态（需辅助功能权限）
func findWindowViaAX(pid: pid_t) -> (rect: CGRect, minimized: Bool)? {
    let appElem = AXUIElementCreateApplication(pid)
    var focusedWinRef: CFTypeRef?
    var status = AXUIElementCopyAttributeValue(appElem, kAXFocusedWindowAttribute as CFString, &focusedWinRef)
    if status != .success || focusedWinRef == nil {
        status = AXUIElementCopyAttributeValue(appElem, kAXMainWindowAttribute as CFString, &focusedWinRef)
    }
    guard status == .success, let winRef = focusedWinRef else {
        return nil
    }
    let winElem = winRef as! AXUIElement

    var minimizedRef: CFTypeRef?
    var isMinimized = false
    if AXUIElementCopyAttributeValue(winElem, kAXMinimizedAttribute as CFString, &minimizedRef) == .success,
       let num = minimizedRef as? NSNumber {
        isMinimized = num.boolValue
    }

    var posRef: CFTypeRef?
    var sizeRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(winElem, kAXPositionAttribute as CFString, &posRef) == .success,
          AXUIElementCopyAttributeValue(winElem, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let posVal = posRef, let sizeVal = sizeRef else {
        return nil
    }
    var pos = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(posVal as! AXValue, .cgPoint, &pos)
    AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)
    if size.width < 200 || size.height < 180 {
        return nil
    }
    return (CGRect(origin: pos, size: size), isMinimized)
}

/// 采集当前一帧所有目标宿主应用窗口状态
func collectSnapshot() -> SnapshotPayload {
    let trusted = AXIsProcessTrusted()
    let frontApp = NSWorkspace.shared.frontmostApplication
    let frontBundle = frontApp?.bundleIdentifier ?? ""
    var frames: [WindowFramePayload] = []

    for (bundleId, clientName) in targetBundleIds {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
        guard let app = apps.first, !app.isTerminated else {
            continue
        }
        let isFront = (frontBundle == bundleId)
        if app.isHidden {
            frames.append(WindowFramePayload(
                bundleId: bundleId,
                client: clientName,
                frontmost: false,
                visible: false,
                minimized: true,
                x: 0, y: 0, width: 0, height: 0
            ))
            continue
        }

        if trusted, let axInfo = findWindowViaAX(pid: app.processIdentifier) {
            frames.append(WindowFramePayload(
                bundleId: bundleId,
                client: clientName,
                frontmost: isFront,
                visible: !axInfo.minimized,
                minimized: axInfo.minimized,
                x: Double(axInfo.rect.origin.x),
                y: Double(axInfo.rect.origin.y),
                width: Double(axInfo.rect.size.width),
                height: Double(axInfo.rect.size.height)
            ))
        } else if let rect = findWindowBoundsViaCG(pid: app.processIdentifier) {
            frames.append(WindowFramePayload(
                bundleId: bundleId,
                client: clientName,
                frontmost: isFront,
                visible: true,
                minimized: false,
                x: Double(rect.origin.x),
                y: Double(rect.origin.y),
                width: Double(rect.size.width),
                height: Double(rect.size.height)
            ))
        }
    }

    return SnapshotPayload(
        accessibilityGranted: trusted,
        frontmostBundleId: frontBundle,
        windows: frames
    )
}

/// 激活或启动指定 Bundle ID 的宿主应用窗口（支持从 Dock 黄色最小化状态可靠还原）
func activateBundle(_ bundleId: String, reopen: Bool = true) {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    if let app = apps.first, !app.isTerminated {
        app.unhide()
        app.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        // 1. 若具备辅助功能权限，遍历全部窗口（不可在首个隐藏辅助窗就提前 break），逐一取消最小化并置前
        if reopen && AXIsProcessTrusted() {
            let axApp = AXUIElementCreateApplication(app.processIdentifier)
            var windowsRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &windowsRef) == .success,
               let winList = windowsRef as? [AXUIElement] {
                for win in winList {
                    var minRef: CFTypeRef?
                    let isMin = (AXUIElementCopyAttributeValue(win, kAXMinimizedAttribute as CFString, &minRef) == .success)
                        && ((minRef as? NSNumber)?.boolValue == true)
                    if isMin {
                        AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
                    }
                    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
                }
            }
        }
        // 2. 向已运行应用发送与点击 Dock 图标等价的 Reopen 事件，即使未授辅助功能也能从最小化状态还原窗口
        if reopen, let appUrl = app.bundleURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
            let cfg = NSWorkspace.OpenConfiguration()
            cfg.activates = true
            NSWorkspace.shared.openApplication(at: appUrl, configuration: cfg, completionHandler: nil)
        }
        return
    }
    if let appUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: appUrl, configuration: cfg, completionHandler: nil)
    }
}

let encoder = JSONEncoder()
var lastLine = ""

func emitSnapshot(force: Bool = false) {
    let snap = collectSnapshot()
    guard let data = try? encoder.encode(snap),
          let str = String(data: data, encoding: .utf8) else {
        return
    }
    if force || str != lastLine {
        lastLine = str
        FileHandle.standardOutput.write((str + "\n").data(using: .utf8)!)
    }
}

// 后台线程读取 stdin 控制指令
DispatchQueue.global(qos: .userInteractive).async {
    while let line = readLine() {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let data = trimmed.data(using: .utf8),
              let cmd = try? JSONDecoder().decode(StdinCommand.self, from: data) else {
            continue
        }
        if cmd.cmd == "activate", let bid = cmd.bundleId {
            let shouldReopen = cmd.reopen ?? true
            DispatchQueue.main.async {
                activateBundle(bid, reopen: shouldReopen)
                emitSnapshot(force: true)
            }
        } else if cmd.cmd == "prompt_accessibility" {
            DispatchQueue.main.async {
                let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(opts)
                emitSnapshot(force: true)
            }
        } else if cmd.cmd == "ping" {
            DispatchQueue.main.async {
                emitSnapshot(force: true)
            }
        }
    }
    exit(0)
}

// 监听应用激活与隐藏事件，立即推送坐标更新
let nc = NSWorkspace.shared.notificationCenter
nc.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { _ in
    emitSnapshot(force: true)
}
nc.addObserver(forName: NSWorkspace.didHideApplicationNotification, object: nil, queue: .main) { _ in
    emitSnapshot(force: true)
}
nc.addObserver(forName: NSWorkspace.didUnhideApplicationNotification, object: nil, queue: .main) { _ in
    emitSnapshot(force: true)
}

// 周期轮询窗口拖拽/缩放（约 120ms，CPU 占用极低）
Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { _ in
    emitSnapshot(force: false)
}

emitSnapshot(force: true)
RunLoop.main.run()
