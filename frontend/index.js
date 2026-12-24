// The Drive backup task is defined before the app loads, so a headless (background) start can run it
import './src/lib/backup/driveTask';
import 'expo-router/entry';
