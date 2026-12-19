export interface PrismaSchemaField {
  name: string;
  type: string;
  attributes: string;
}

export interface PrismaSchemaModel {
  name: string;
  fields: PrismaSchemaField[];
  attributes: string[];
}

const MODEL_BLOCK_PATTERN = /^model\s+([A-Za-z_]\w*)\s*\{([\s\S]*?)^\}/gm;
const FIELD_PATTERN = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\[\]|\?)?)(?:\s+(.*))?$/;

/**
 * @description Extrae campos y atributos de modelos Prisma para auditorías locales.
 * @param {string} schema - Contenido del archivo schema.prisma.
 * @returns {PrismaSchemaModel[]} Modelos, campos y atributos declarados.
 */
export function parsePrismaSchemaModels(schema: string): PrismaSchemaModel[] {
  return Array.from(schema.matchAll(MODEL_BLOCK_PATTERN), ([, name, body]) => {
    const fields: PrismaSchemaField[] = [];
    const attributes: string[] = [];

    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) continue;
      if (line.startsWith('@@')) {
        attributes.push(line);
        continue;
      }

      const match = FIELD_PATTERN.exec(line);
      if (match) {
        fields.push({
          name: match[1],
          type: match[2],
          attributes: match[3] ?? '',
        });
      }
    }

    return { name, fields, attributes };
  });
}
