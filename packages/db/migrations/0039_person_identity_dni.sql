-- A person is their DNI, whatever the document's label (odd/tasks/buyer-identity-dni.md S2, S3). Every
-- identifier of a person given as CUIT or CUIL (11 digits, prefix 20, 23, 24 or 27; their check digit was
-- validated when stored) becomes that person's DNI, its digits 3 to 10. Where the same contact already
-- holds that DNI, the row is redundant and goes. Where another contact of the organization holds it, the
-- row is left as it is and counted: contacts are never merged here. A company's CUIT (30, 33, 34) is
-- untouched, and so are orders: they keep their contact. Rows are taken oldest first, so when two contacts
-- carry the same person's CUIT or CUIL the first one stored gets the DNI. Runs as the migration owner,
-- outside the tenant policy, over every organization; the notice gives counts, never a document number.
-- The type is compared as text: on a new database 0033's enum value CUIL is not committed yet when this
-- runs in the same transaction, and Postgres refuses it as an enum literal.
DO $$
DECLARE
	r record;
	holder uuid;
	rewritten integer := 0;
	removed integer := 0;
	conflicts integer := 0;
BEGIN
	FOR r IN
		SELECT id, organization_id, contact_id, substr(document_number, 3, 8) AS dni
		FROM app.contact_identifiers
		WHERE document_type::text IN ('CUIT', 'CUIL') AND document_number ~ '^(20|23|24|27)[0-9]{9}$'
		ORDER BY created_at, id
	LOOP
		SELECT contact_id INTO holder
		FROM app.contact_identifiers
		WHERE organization_id = r.organization_id AND document_type = 'DNI' AND document_number = r.dni;
		IF NOT FOUND THEN
			UPDATE app.contact_identifiers SET document_type = 'DNI', document_number = r.dni WHERE id = r.id;
			rewritten := rewritten + 1;
		ELSIF holder = r.contact_id THEN
			DELETE FROM app.contact_identifiers WHERE id = r.id;
			removed := removed + 1;
		ELSE
			conflicts := conflicts + 1;
		END IF;
	END LOOP;
	RAISE NOTICE 'person identity: % CUIT/CUIL identifiers rewritten to DNI, % redundant removed, % left as they were because another contact holds that DNI', rewritten, removed, conflicts;
END $$;
