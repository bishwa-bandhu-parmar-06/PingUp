-- people who never changed their about still had the old app name in it
UPDATE "users" SET "about" = 'Hey there! I am using Vaanio' WHERE "about" = 'Hey there! I am using PingUp';
