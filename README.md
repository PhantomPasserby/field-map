# Field map

An offline map for iPhone. It shows your location over layers you can switch on and off.

The app holds no map data. You load a map file on the phone, and it stays there. Don't add map files to this repo.

You can save finds in the app. They are kept on the phone, apart from the map file, and backed up as GeoJSON.

To change the app, edit the files, then raise `VERSION` in `sw.js` and the number in the `app-N` file names, so phones fetch the new copy.
