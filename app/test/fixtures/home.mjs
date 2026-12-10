// A made-up home for the driver tests: the Pi on 192.168.50.x (wired) and 10.0.0.x (Wi-Fi), lights also allowed on 192.168.1.x.
// (Files in app/test/ all run as tests; this one has none.)
import { Home, parseNet } from "../../server/network.mjs";
export const testHome = () => new Home({
  interfaces: () => [
    { name: "eth0", address: "192.168.50.2", internal: false, net: parseNet("192.168.50.0/24") },
    { name: "wlan0", address: "10.0.0.2", internal: false, net: parseNet("10.0.0.0/24") },
  ],
  config: () => ({ interfaces: null, allow: [], lights: ["192.168.1.0/24"] }),
});
