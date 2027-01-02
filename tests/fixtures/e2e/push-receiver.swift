// Not ported: the app of the live runs of ./apns, built by
// tests/helpers/e2e/push-receiver.js for a simulator: it asks for the token of its
// device, writes a line of JSON for what came of it and for each push it is given,
// and shows them on its screen.
import UIKit
import UserNotifications

let log = UITextView()

func tell(_ value: [String: Any]) {
  guard let line = try? JSONSerialization.data(withJSONObject: value) else { return }
  FileHandle.standardOutput.write(line + Data([10]))
  guard let push = value["push"] as? [String: Any], let aps = push["aps"] as? [String: Any] else { return }
  let alert = aps["alert"] as? [String: Any]
  let shown = alert?.compactMap { $0.value as? String }.joined(separator: "\n") ?? "data alone"
  log.text = "\(log.text ?? "")\(shown.prefix(200))\n\n"
}

final class Scene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene else { return }
    let controller = UIViewController()
    controller.view = log
    log.isEditable = false
    log.font = .systemFont(ofSize: 17)
    log.text = "@alexify/mailer, the pushes of a live run:\n\n"
    window = UIWindow(windowScene: scene)
    window?.rootViewController = controller
    window?.makeKeyAndVisible()
  }
}

@main
final class Receiver: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(
    _ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    // Provisional: it asks the person nothing.
    center.requestAuthorization(options: [.alert, .badge, .sound, .provisional]) { _, _ in
      DispatchQueue.main.async { app.registerForRemoteNotifications() }
    }
    return true
  }

  func application(
    _ app: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
    configuration.delegateClass = Scene.self
    return configuration
  }

  func application(_ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    tell(["token": token.map { String(format: "%02x", $0) }.joined()])
  }

  func application(_ app: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    tell(["failure": error.localizedDescription])
  }

  // A push of data alone.
  func application(
    _ app: UIApplication, didReceiveRemoteNotification push: [AnyHashable: Any],
    fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    tell(["push": push])
    done(.newData)
  }

  // A push with an alert, while the app is open.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    tell(["push": notification.request.content.userInfo])
    done([.banner, .list])
  }
}
