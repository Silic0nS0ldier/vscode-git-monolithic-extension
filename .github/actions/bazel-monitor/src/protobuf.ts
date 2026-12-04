export interface ProtobufField {
    number: number;
    value: bigint | Buffer;
    wireType: number;
}

export function readVarint(buffer: Buffer, offset: number): [bigint, number] {
    let value = 0n;
    let shift = 0n;
    let next = offset;
    while (next < buffer.length) {
        const byte = buffer[next++];
        if (byte === undefined) {
            throw new Error(`Unexpected end of protobuf data at offset ${next - 1}`);
        }
        value |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) {
            return [value, next];
        }
        shift += 7n;
        if (shift > 70n) {
            break;
        }
    }
    throw new Error(`Invalid protobuf varint at offset ${offset}`);
}

export function protobufFields(buffer: Buffer): ProtobufField[] {
    const fields: ProtobufField[] = [];
    let offset = 0;
    while (offset < buffer.length) {
        const [tag, tagEnd] = readVarint(buffer, offset);
        offset = tagEnd;
        const number = Number(tag >> 3n);
        const wireType = Number(tag & 7n);
        if (wireType === 0) {
            const [value, next] = readVarint(buffer, offset);
            fields.push({ number, value, wireType });
            offset = next;
        } else if (wireType === 1) {
            fields.push({ number, value: buffer.subarray(offset, offset + 8), wireType });
            offset += 8;
        } else if (wireType === 2) {
            const [length, next] = readVarint(buffer, offset);
            const end = next + Number(length);
            fields.push({ number, value: buffer.subarray(next, end), wireType });
            offset = end;
        } else if (wireType === 5) {
            fields.push({ number, value: buffer.subarray(offset, offset + 4), wireType });
            offset += 4;
        } else {
            throw new Error(`Unsupported protobuf wire type ${wireType} at field ${number}`);
        }
    }
    return fields;
}

export function fieldBytes(fields: ProtobufField[], number: number): Buffer | undefined {
    const field = fields.find(item => item.number === number && item.wireType === 2);
    return Buffer.isBuffer(field?.value) ? field.value : undefined;
}

export function fieldNumber(fields: ProtobufField[], number: number): number {
    const field = fields.find(item => item.number === number && item.wireType === 0);
    return field === undefined ? 0 : Number(field.value);
}

export function fieldText(fields: ProtobufField[], number: number): string {
    return fieldBytes(fields, number)?.toString() ?? "";
}
