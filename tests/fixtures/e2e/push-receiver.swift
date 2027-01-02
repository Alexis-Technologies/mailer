// Not ported: the app of the live runs of ./apns, built by
// tests/helpers/e2e/push-receiver.js with the Swift of the command line tools: it
// asks for the token of this Mac, and writes a line of JSON for what came of it
// and for each push it is given.
import AppKit
import UserNotifications

func tell(_ value: [String: Any]) {
  guard let line = try? JSONSerialization.data(withJSONObject: value) else { return }
  FileHandle.standardOutput.write(line + Data([10]))
}

final class Receiver: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    // Provisional: it asks the person nothing, and what comes is not shown.
    center.requestAuthorization(options: [.alert, .badge, .sound, .provisional]) { granted, error in
      tell(["granted": granted, "reason": error?.localizedDescription ?? ""])
      DispatchQueue.main.async { NSApplication.shared.registerForRemoteNotifications() }
    }
  }

  func application(_ app: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    tell(["token": token.map { String(format: "%02x", $0) }.joined()])
  }

  func application(_ app: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    tell(["failure": error.localizedDescription])
  }

  func application(_ app: NSApplication, didReceiveRemoteNotification push: [String: Any]) {
    tell(["by": "app", "push": push])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let content = notification.request.content
    tell([
      "by": "center", "push": content.userInfo as? [String: Any] ?? [:], "title": content.title,
      "body": content.body, "thread": content.threadIdentifier,
    ])
    done([])
  }
}

let app = NSApplication.shared
let receiver = Receiver()
app.delegate = receiver
app.setActivationPolicy(.accessory)
app.run()
