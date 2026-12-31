-- The preference follows the user's pinned version. No marked row means standard text.
ALTER TABLE plugin_library ADD COLUMN is_default BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX plugin_library_one_default ON plugin_library(user_id) WHERE is_default;

-- A quick message must actually consume its single input. Match complete tokens only.
CREATE FUNCTION supports_quick_input(v plugin_versions)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT v.kind IN ('Inline', 'Block')
        AND strpos(code, '{{selection}}') = 0
        AND CASE jsonb_array_length(v.uniforms)
            WHEN 1 THEN v.uniforms->0->>'type' = 'String'
                AND strpos(code, '{{' || (v.uniforms->0->>'name') || '}}') > 0
            -- Legacy releases could omit the schema for the starter placeholders.
            WHEN 0 THEN strpos(code, '{{text}}') > 0
                AND code !~ '\{\{(color|height|speed|align|stars)\}\}'
            ELSE false
        END
    FROM (SELECT v.html || E'\n' || v.css || E'\n' || v.js AS code) AS template
$$;
