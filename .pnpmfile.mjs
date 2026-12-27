function readPackage(pkg, context) {
    if (pkg.name?.includes("typescript-eslint") && pkg.peerDependencies?.typescript) {
        // TODO Remove once typescript-eslint's `typescript` peer range allows 7.x. Its experimental native (TypeScript 7)
        // backends still need TypeScript 6 installed alongside.
        // https://github.com/typescript-eslint/typescript-eslint/issues/13457
        delete pkg.peerDependencies.typescript;
        context.log(`Overriding typescript peer dependency for ${pkg.name}`);
        if (pkg.dependencies == null) {
            pkg.dependencies = {};
        }
        pkg.dependencies.typescript = "^6.0.2";
    }

    return pkg;
}

export const hooks = {
    readPackage,
};
