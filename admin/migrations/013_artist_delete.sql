-- The admin can delete an artist that was never published and has no
-- tracks (see handler.js's deleteArtist()); tracks still block it through
-- their foreign key, and memberships go with the artist.
GRANT DELETE ON energy_hour.artist TO :"app_role";
