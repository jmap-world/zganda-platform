# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

"""A python-dbusmock template of xdg-desktop-portal's front end, org.freedesktop.portal.Desktop.

It serves the two portals the smoke program's desktop checks reach:

- Settings: ReadAll, Read and ReadOne over a store that holds `org.freedesktop.appearance`
  `color-scheme`, set from the `color-scheme` parameter (0 when absent). The mock interface's
  ChangeSetting stores a value and emits SettingChanged, as the real portal does when the user
  changes it.
- FileChooser: OpenFile, which python-dbusmock records in its call log (GetMethodCalls), and
  which answers on a Request object at the path the portal documents, with response 1: the
  user cancelled.

The property `version` of each interface is the one Qt reads to decide whether to use the portal.
"""

import dbus
from dbusmock import MOCK_IFACE, mockobject
from gi.repository import GLib

BUS_NAME = "org.freedesktop.portal.Desktop"
MAIN_OBJ = "/org/freedesktop/portal/desktop"
MAIN_IFACE = "org.freedesktop.portal.Settings"
SYSTEM_BUS = False

SETTINGS_IFACE = MAIN_IFACE
FILE_CHOOSER_IFACE = "org.freedesktop.portal.FileChooser"
REQUEST_IFACE = "org.freedesktop.portal.Request"
NOT_FOUND = "org.freedesktop.portal.Error.NotFound"
APPEARANCE = "org.freedesktop.appearance"
CANCELLED = dbus.UInt32(1)


def load(mock, parameters):
    mock.settings = {
        APPEARANCE: {"color-scheme": dbus.UInt32(parameters.get("color-scheme", 0))},
    }
    mock.AddProperties(SETTINGS_IFACE, {"version": dbus.UInt32(2)})
    mock.AddProperties(FILE_CHOOSER_IFACE, {"version": dbus.UInt32(4)})


def _matches(namespace, patterns):
    """Whether a namespace is one ReadAll asks for: every one for an empty list, and a pattern
    that ends in `*` matches by prefix."""
    if not patterns:
        return True
    for pattern in patterns:
        if pattern.endswith("*") and namespace.startswith(pattern[:-1]):
            return True
        if namespace == pattern:
            return True
    return False


def _value(mock, namespace, key):
    try:
        return mock.settings[namespace][key]
    except KeyError:
        raise dbus.exceptions.DBusException(
            f"no setting {namespace} {key}", name=NOT_FOUND
        ) from None


@dbus.service.method(SETTINGS_IFACE, in_signature="as", out_signature="a{sa{sv}}")
def ReadAll(self, namespaces):
    return dbus.Dictionary(
        {
            namespace: dbus.Dictionary(values, signature="sv")
            for namespace, values in self.settings.items()
            if _matches(namespace, namespaces)
        },
        signature="sa{sv}",
    )


# Read is the deprecated form of ReadOne, which wraps the value in one more variant.
@dbus.service.method(SETTINGS_IFACE, in_signature="ss", out_signature="v")
def Read(self, namespace, key):
    value = _value(self, namespace, key)
    return type(value)(value, variant_level=2)


@dbus.service.method(SETTINGS_IFACE, in_signature="ss", out_signature="v")
def ReadOne(self, namespace, key):
    return _value(self, namespace, key)


@dbus.service.method(MOCK_IFACE, in_signature="ssv", out_signature="")
def ChangeSetting(self, namespace, key, value):
    self.settings.setdefault(namespace, {})[key] = value
    self.EmitSignal(SETTINGS_IFACE, "SettingChanged", "ssv", [namespace, key, value])


def _request_path(sender, token):
    """The Request object's path for a call: the sender's unique name without its leading colon,
    with each dot made an underscore, then the caller's handle token."""
    return f"{MAIN_OBJ}/request/{sender[1:].replace('.', '_')}/{token}"


@dbus.service.method(
    FILE_CHOOSER_IFACE,
    in_signature="ssa{sv}",
    out_signature="o",
    sender_keyword="sender",
)
def OpenFile(self, parent_window, title, options, sender=None):
    token = str(options.get("handle_token", "t"))
    path = _request_path(sender, token)
    if path not in mockobject.objects:
        self.AddObject(path, REQUEST_IFACE, {}, [("Close", "", "", "")])
    request = mockobject.objects[path]

    # The client subscribes to Response once this call has returned, so the answer is sent from
    # the main loop after the reply. A client that subscribes later misses it and keeps waiting,
    # which the checks do not rely on.
    def respond():
        results = dbus.Dictionary({}, signature="sv")
        request.EmitSignal(REQUEST_IFACE, "Response", "ua{sv}", [CANCELLED, results])
        return False

    GLib.idle_add(respond)
    return dbus.ObjectPath(path)

