"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const commons_api_1 = require("@verdaccio/commons-api");
const axios_1 = __importDefault(require("axios"));
const fleetbaseClient_1 = require("./fleetbaseClient");
const getConfigValue_1 = __importDefault(require("./getConfigValue"));
class FleetbaseAuthPlugin {
    config;
    fleetbaseClient;
    logger;
    protectedPrefixes;
    defaultProtectedPrefixes = '@fleetbase,fleetbase,@flb,@fleetbase-extension,@flb-extension';
    constructor(config, options) {
        this.config = Object.assign(config, config.auth['@fleetbase/verdaccio-fleetbase-auth']);
        this.logger = options.logger;
        this.fleetbaseClient = (0, fleetbaseClient_1.createFleetbaseClient)(this.config);
        this.protectedPrefixes = (0, getConfigValue_1.default)('PROTECTED_PREFIXES', this.config) ?? '@fleetbase,fleetbase,@flb,@fleetbase-extension,@flb-extension';
    }
    isNotProtectedPackage(packageName) {
        const prefixes = this.protectedPrefixes.split(',');
        for (const prefix of prefixes) {
            if (packageName.startsWith(prefix)) {
                return false;
            }
        }
        return true;
    }
    async authenticate(identity, password, callback) {
        this.logger.debug({ identity }, 'Auth::authenticate() - Authenticating user with identity: @{identity}');
        try {
            const response = await this.fleetbaseClient.post('auth/authenticate', { identity, password });
            this.logger.debug({ response: response.data }, 'Auth::authenticate() - Response from Fleetbase: @{response}');
            const { groups } = response.data;
            this.logger.debug({ groups: JSON.stringify(groups) }, 'Auth::authenticate() - Groups: @{groups}');
            callback(null, groups);
        }
        catch (error) {
            // Invalid credentials (or an unreachable Fleetbase API) must surface as 401, never 409.
            const errorMessage = this.extractErrorMessage(error, 'Authentication failed');
            this.logger.debug({ error: errorMessage }, 'Auth::authenticate() - Authentication failed with error: @{error}');
            callback((0, commons_api_1.getUnauthorized)(errorMessage));
        }
    }
    async adduser(identity, password, callback) {
        // Never log the password or the issued token.
        this.logger.debug({ identity }, 'Auth::addUser() - Creating registry user with identity: @{identity}');
        try {
            await this.fleetbaseClient.post('auth/add-user', { identity, password });
            this.logger.debug({ identity }, 'Auth::addUser() - Registry user created for identity: @{identity}');
            callback(null, true);
        }
        catch (error) {
            const errorMessage = this.extractErrorMessage(error, 'Authentication failed for creating developer account');
            const status = this.extractClientErrorStatus(error) ?? commons_api_1.HTTP_STATUS.UNAUTHORIZED;
            this.logger.debug({ error: errorMessage, status }, 'Auth::addUser() - Failed with error: @{error} (status @{status})');
            callback((0, commons_api_1.getCode)(status, errorMessage));
        }
    }
    /**
     * Prefer the message returned by the Fleetbase API, then the error's own message, then the fallback.
     */
    extractErrorMessage(error, fallback) {
        if (axios_1.default.isAxiosError(error)) {
            const data = error.response?.data;
            if (data && typeof data === 'object') {
                if (typeof data.message === 'string' && data.message)
                    return data.message;
                if (typeof data.error === 'string' && data.error)
                    return data.error;
            }
            return error.message || fallback;
        }
        return error instanceof Error && error.message ? error.message : fallback;
    }
    /**
     * Returns the upstream 4xx status when the Fleetbase API answered with one, otherwise undefined.
     */
    extractClientErrorStatus(error) {
        if (axios_1.default.isAxiosError(error) && error.response) {
            const status = error.response.status;
            if (status >= 400 && status < 500)
                return status;
        }
        return undefined;
    }
    async allow_access(user, pkg, callback) {
        // Allow access should check with Fleetbase API and see that registry user has access to the extension
        this.logger.debug({ user }, 'Auth::allow_access() - User: @{user}');
        this.logger.debug({ pkg }, 'Auth::allow_access() - Package: @{pkg}');
        // If not a protected package just allow access without server check
        if (this.isNotProtectedPackage(pkg.name)) {
            this.logger.debug({ packageName: pkg.name }, 'Auth::allow_access() - (No Check) Access Allowed: @{packageName}');
            callback(null, true);
            return;
        }
        // Check with server if access is allowed
        try {
            this.logger.debug({ packageName: pkg.name, identity: user.name, groups: user.groups }, 'Auth::allow_access() Request Params: { identity: @{identity}, package: @{packageName}, groups: @{groups} }');
            const response = await this.fleetbaseClient.post('auth/check-access', { identity: user.name, package: pkg.name, groups: user.groups });
            this.logger.debug({ response: response.data }, 'Auth::allow_access() - Response from Fleetbase: @{response}');
            const { allowed } = response.data;
            this.logger.debug({ allowed }, 'Auth::allow_access() - Allowed: @{allowed}');
            callback(null, allowed);
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Access denied';
            const err = (0, commons_api_1.getForbidden)(errorMessage);
            this.logger.debug({ error: errorMessage }, 'Auth::allow_access() - Access not granted: @{error}');
            callback(err, false);
        }
    }
    async allow_publish(user, pkg, callback) {
        // Allow publish should check with Fleetbase API for the extension and check the status for approved
        // After publish registry should update the extension as published
        this.logger.debug({ user }, 'Auth::allow_publish() - User: @{user}');
        this.logger.debug({ pkg }, 'Auth::allow_publish() - Package: @{pkg}');
        try {
            const response = await this.fleetbaseClient.post('auth/check-publish', { identity: user.name, package: pkg.name, groups: user.groups });
            this.logger.debug({ response: response.data }, 'Auth::allow_publish() - Response from Fleetbase: @{response}');
            const { allowed } = response.data;
            this.logger.debug({ allowed }, 'Auth::allow_publish() - Allowed: @{allowed}');
            callback(null, allowed);
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Publish forbidden';
            const err = (0, commons_api_1.getForbidden)(errorMessage);
            this.logger.debug({ error: errorMessage }, 'Auth::allow_publish() - Publish forbidden: @{error}');
            callback(err, false);
        }
    }
}
exports.default = FleetbaseAuthPlugin;
