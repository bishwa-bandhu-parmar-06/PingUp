// The Drive backup task is defined before the app loads, so a headless (background) start can run it
import './src/lib/backup/driveTask';
// message pushes and notification replies run a headless task (PingUpMessages) while Vaanio is closed
import './src/lib/bg/registerTasks';
import 'expo-router/entry';
