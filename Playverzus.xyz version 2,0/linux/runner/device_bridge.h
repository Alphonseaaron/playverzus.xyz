#ifndef RUNNER_DEVICE_BRIDGE_H_
#define RUNNER_DEVICE_BRIDGE_H_

#include <flutter_linux/flutter_linux.h>

/// Registers the `xyz.playverzus.v2/device_bridge` method channel on Linux GTK.
FlMethodChannel* playverzus_register_device_bridge(FlPluginRegistry* registry);

/// Stops any active capture timer and releases static Linux frame state cleanly.
void playverzus_dispose_device_bridge();

#endif  // RUNNER_DEVICE_BRIDGE_H_
