#!/usr/bin/env python3
"""Static check of the 1.0.54 rule: the notification is the switch.

While the receive notification is up the app runs; dismissing it stops the app,
and no silent path (STICKY, the periodic job, boot, the network watcher) brings
it back until he opens the app again. Also: with notifications turned off there
is no switch, so the app only listens while one of its screens is open.

usage: check-background-rule.py <app source dir>
"""
import re, sys, os

root = sys.argv[1] if len(sys.argv) > 1 else '.'
src = os.path.join(root, 'src', 'com', 'bplus', 'share')
man = os.path.join(root, 'AndroidManifest.xml')

def read(name):
    with open(os.path.join(src, name), encoding='utf-8') as f:
        return f.read()

fails = []
def want(cond, msg):
    if not cond:
        fails.append(msg)

svc = read('TransferService.java')
recv = read('StopOnDismissReceiver.java')
app = read('App.java')
boot = read('BootReceiver.java')
job = read('KeepAliveJob.java')
main = read('MainActivity.java')
net = read('LocalNetwork.java')
settings = read('SettingsActivity.java')
manifest = open(man, encoding='utf-8').read()

# 1. the notification can be dismissed and carries the stop hook
want(re.search(r'setOngoing\(false\)', svc) is not None, 'the receive notification is still ongoing (cannot be dismissed)')
want('StopOnDismissReceiver.class' in svc, 'the notification has no delete intent to the stop receiver')

# 2. dismissing records the choice and stops the service
want('"receiveOff", "1"' in recv.replace('receiveOff", "1"', '"receiveOff", "1"'), 'the receiver does not record receiveOff')
want('stopService' in recv, 'the receiver does not stop the service')
want('android:name=".StopOnDismissReceiver"' in manifest, 'the receiver is not in the manifest')

# 3. the service refuses to start when he turned it off, unless he opened the app
want(re.search(r'start\(Context c, boolean byUser\)', svc) is not None, 'no byUser start path')
want(re.search(r'if \(byUser\) Store\.set\("receiveOff", "0"\);\s*\n\s*else if \("1"\.equals\(Store\.get\("receiveOff", "0"\)\)\) return;', svc) is not None,
     'start() does not honour the receiveOff flag')
want(re.search(r'onStartCommand[\s\S]{0,400}receiveOff[\s\S]{0,200}START_NOT_STICKY', svc) is not None,
     'onStartCommand can come back after he dismissed the notification')

# 4. every silent path goes through that gate; only a screen he opened forces it
want('TransferService.start(this,true)' in main, 'opening the app does not turn receiving back on')
want(re.search(r'TransferService\.start\(a, true\)', app) is not None, 'the notification-blocked path does not force a start from the app')
for name, text in (('BootReceiver', boot), ('KeepAliveJob', job), ('LocalNetwork', net)):
    want(not re.search(r'TransferService\.start\([^)]*,\s*true\)', text), name + ' forces a start behind his back')
# In App a forced start is only allowed from the lifecycle callback, which means one
# of our screens came to the front - that is him opening the app.
started = re.search(r'onActivityStarted[\s\S]{0,300}?\}', app)
want(started is not None and 'start(a, true)' in started.group(0), 'the notification-blocked start is not tied to a screen coming to the front')
outside = app.replace(started.group(0), '') if started else app
want(not re.search(r'TransferService\.start\([^)]*,\s*true\)', outside), 'App forces a start outside the screen-open path')

# 5. notifications off: nothing on screen, so nothing listens in the background
want('notificationsBlocked' in app and 'stopService' in app, 'the app does not stop listening when notifications are off')
want('notificationsBlocked' in settings, 'Settings does not say when notifications are off')
want('ACTION_APP_NOTIFICATION_SETTINGS' in read('Background.java'), 'no way to open the notification settings')

if fails:
    print('FAIL')
    for f in fails:
        print(' -', f)
    sys.exit(1)
print('background rule: notification is the switch, no silent revival, and notifications-off is handled')
