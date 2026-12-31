-- Extend the first-party collection without changing anyone's default or
-- restoring a starter they deliberately removed.
CREATE TEMP TABLE starter_media ON COMMIT DROP AS
SELECT slot::smallint AS position,
       ('9bb66bd1-846d-40c1-bc60-' || lpad(slot::text, 12, '0'))::uuid AS plugin_id,
       ('1a33f742-3aca-478c-92be-' || lpad(slot::text, 12, '0'))::uuid AS version_id,
       name, html, css,
       jsonb_build_array(jsonb_build_object(
           'name', 'file', 'label', name, 'type', kind, 'required', true,
           'initial', NULL, 'multiple', multiple, 'accept', accept,
           'maxCount', CASE WHEN multiple THEN 64 ELSE 1 END, 'maxSize', 209715200
       )) AS uniforms
FROM (VALUES
    (18, 'Фото', 'Image', 'image/*', false,
     '<img src="{{file}}" alt="Фото">',
     'img { display:block; max-width:100%; max-height:330px; object-fit:contain; border-radius:10px; }'),
    (19, 'Видео', 'Video', 'video/*', false,
     '<video src="{{file}}" controls playsinline preload="metadata"></video>',
     'video { display:block; max-width:100%; max-height:330px; border-radius:10px; background:#000; }'),
    (20, 'Аудио', 'Audio', 'audio/*', false,
     '<audio src="{{file}}" controls preload="metadata"></audio>',
     'audio { display:block; width:100%; max-width:420px; }'),
    (21, 'Галерея', 'Image', 'image/*', true,
     '<div class="gallery" data-media-gallery="{{file}}"></div>',
     '.gallery { display:flex; gap:6px; overflow-x:auto; scroll-snap-type:x proximity; }
      .gallery img { max-width:100%; height:180px; object-fit:contain; border-radius:10px; scroll-snap-align:start; }'),
    (22, 'Файл', 'File', '', false,
     '<a href="{{file}}" download><b>↓</b><span data-media-name="{{file}}"></span></a>',
     'a { display:flex; align-items:center; gap:10px; padding:8px; border-radius:12px; color:inherit; background:#818cf81c; text-decoration:none; }
      b { display:grid; place-items:center; flex:0 0 36px; height:36px; border-radius:50%; background:#4f46e5; color:white; font-size:22px; }
      span { min-width:0; overflow-wrap:anywhere; }')
) AS items(slot, name, kind, accept, multiple, html, css);

INSERT INTO plugins (id, author_id, name)
SELECT plugin_id, 'cb80a85e-a63b-491a-b945-410c607cf10d', name FROM starter_media;

INSERT INTO plugin_versions (id, plugin_id, version, stable, kind, html, css, js, uniforms, resources)
SELECT version_id, plugin_id, 1, true, 'Block', html, css, '', uniforms, '{}' FROM starter_media;

INSERT INTO plugin_starters (plugin_id, version_id, position)
SELECT plugin_id, version_id, position FROM starter_media;

INSERT INTO plugin_library (user_id, plugin_id, version_id)
SELECT u.id, s.plugin_id, s.version_id FROM users u CROSS JOIN starter_media s;
