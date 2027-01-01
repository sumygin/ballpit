import SwiftUI
import Capacitor
import AVFoundation
import CoreHaptics

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        BallpitViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

class BallpitViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(BallpitSoundPlugin())
    }
}

// The app's sounds, played natively: audible with the silent switch on, mixed with the user's music,
// and no "now playing" banner (web audio can't do all three). app.js decides what to play.
class BallpitSoundPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BallpitSoundPlugin"
    let jsName = "BallpitSound"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise)!,
        CAPPluginMethod(name: "buzz", returnType: CAPPluginReturnPromise)!,
    ]

    private let engine = AVAudioEngine()
    private let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)!
    private var players: [AVAudioPlayerNode] = []
    private var next = 0

    private func start() throws {
        if engine.isRunning { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, options: .mixWithOthers)
        try session.setActive(true)
        if players.isEmpty {
            for _ in 0..<12 {
                let player = AVAudioPlayerNode()
                engine.attach(player)
                engine.connect(player, to: engine.mainMixerNode, format: format)
                players.append(player)
            }
        }
        try engine.start()
    }

    private var haptics: CHHapticEngine?

    // a haptic pattern. Each event is [seconds from now, strength, sharpness] for a knock,
    // with a fourth number, how long in seconds, for a rumble. app.js decides what to play.
    @objc func buzz(_ call: CAPPluginCall) {
        let events: [CHHapticEvent] = (call.getArray("events") ?? []).compactMap { item in
            let n = (item as? [Any] ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
            guard n.count >= 3 else { return nil }
            let feel = [
                CHHapticEventParameter(parameterID: .hapticIntensity, value: Float(n[1])),
                CHHapticEventParameter(parameterID: .hapticSharpness, value: Float(n[2])),
            ]
            return n.count > 3
                ? CHHapticEvent(eventType: .hapticContinuous, parameters: feel, relativeTime: n[0], duration: n[3])
                : CHHapticEvent(eventType: .hapticTransient, parameters: feel, relativeTime: n[0])
        }
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return call.resolve() }
        DispatchQueue.main.async {
            do {
                if self.haptics == nil {
                    let engine = try CHHapticEngine()
                    engine.playsHapticsOnly = true
                    self.haptics = engine
                }
                try self.haptics?.start() // it stops when the app goes to the background
                try self.haptics?.makePlayer(with: CHHapticPattern(events: events, parameters: [])).start(atTime: CHHapticTimeImmediate)
                call.resolve()
            } catch {
                self.haptics = nil // a fresh one next time
                call.reject("no haptics", nil, error)
            }
        }
    }

    // one blip, the same shape as blip() in app.js: a falling tone with a fast attack and fade
    @objc func play(_ call: CAPPluginCall) {
        let type = call.getString("type")
        let f0 = call.getDouble("f0") ?? 440
        let f1 = call.getDouble("f1") ?? 220
        let dur = call.getDouble("dur") ?? 0.1
        let vol = call.getDouble("vol") ?? 0.1
        // how the theme colours it, as grainy() in app.js
        let hz = call.getDouble("hz") ?? 0
        let steps = call.getDouble("steps") ?? 0
        let grain = call.getDouble("grain") ?? 0
        let attack = call.getDouble("attack") ?? 0.004
        do { try start() } catch { return call.reject("no audio", nil, error) }

        let rate = format.sampleRate
        let count = AVAudioFrameCount(max(1, min(dur, 1) * rate))
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count),
              let out = buffer.floatChannelData?[0] else { return call.reject("no buffer") }
        buffer.frameLength = count
        let floor = 0.0001
        var phase = 0.0, held = 0.0, slot = -1
        for i in 0..<Int(count) {
            let t = Double(i) / rate
            let freq = f0 * pow(f1 / f0, min(1, t / (dur * 0.8)))
            let gain = t < attack
                ? floor * pow(vol / floor, t / attack)
                : vol * pow(floor / vol, (t - attack) / max(0.001, dur - attack))
            var wave = type == "square" ? (sin(phase) >= 0 ? 0.6 : -0.6)
                : type == "triangle" ? 2 / Double.pi * asin(sin(phase)) : sin(phase)
            if grain > 0 { wave += Double.random(in: -1...1) * grain }
            if hz > 0 && steps > 0 { // hold each value a while, and only allow a few of them
                let now = Int(t * hz)
                if now != slot { slot = now; held = (wave * steps).rounded() / steps }
                wave = held
            }
            out[i] = Float(wave * gain)
            phase += 2 * Double.pi * freq / rate
        }

        let player = players[next]
        next = (next + 1) % players.count
        player.scheduleBuffer(buffer, at: nil, options: .interrupts)
        player.play()
        call.resolve()
    }
}
