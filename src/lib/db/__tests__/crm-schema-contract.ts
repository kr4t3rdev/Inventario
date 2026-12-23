import { getPrismaSchemaModel } from './prisma-schema';

// Adapt the existing schema parser to the precise field/constraint assertions in the CRM contracts.
// No live database or generated runtime metadata is required.
const tuple = (attribute: string, name: string): string[] | undefined => {
  const match = attribute.match(new RegExp(name + '\\s*:\\s*\\[([^\\]]+)\\]'));
  return match?.[1].split(',').map(v => v.trim());
};

const modelTuple = (attribute: string): string[] | undefined =>
  attribute.match(/\[([^\]]+)\]/)?.[1].split(',').map(v => v.trim());

export function getCrmSchemaContract(name: string) {
  const model = getPrismaSchemaModel(name);
  if (!model) return undefined;
  const key = model.attributes.find(a => a.startsWith('@@id('));
  return {
    primaryKey: key ? { fields: modelTuple(key) } : undefined,
    uniqueFields: model.attributes.filter(a => a.startsWith('@@unique(')).map(modelTuple),
    fields: model.fields.map(field => {
      const value = field.attributes.match(/@default\(("[^"]*"|true|false|-?\d+)\)/)?.[1];
      return {
        name: field.name,
        type: field.type.replace(/\?|\[\]$/g, ''),
        isRequired: !field.type.endsWith('?'),
        isId: /(?:^|\s)@id(?:\s|$|\()/.test(field.attributes),
        relationFromFields: tuple(field.attributes, 'fields'),
        default: value === undefined ? undefined : JSON.parse(value) as unknown,
      };
    }),
  };
}
