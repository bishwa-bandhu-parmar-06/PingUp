-- a blank about came from an emptied box while setting up the profile
UPDATE "users" SET "about" = 'Hey there! I am using Vaanio' WHERE btrim("about") = '';
