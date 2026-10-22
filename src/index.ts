import { IPluginAuth, AuthPluginPackage, Callback, Config, RemoteUser, AllowAccess, AuthAccessCallback, PackageAccess, Logger } from '@verdaccio/types';
import { getUnauthorized, getForbidden, getCode, HTTP_STATUS } from '@verdaccio/commons-api';
import axios from 'axios';
import { createFleetbaseClient, IFleetbaseClient } from './fleetbaseClient';
import { FleetbaseRegistryAuthConfig } from './config';
import { Application } from 'express';
import getConfigValue from './getConfigValue';

export { FleetbaseRegistryAuthConfig };
export default class FleetbaseAuthPlugin implements IPluginAuth<Config> {
    private config: FleetbaseRegistryAuthConfig;
    private fleetbaseClient: IFleetbaseClient;
    private logger: Logger;
    private protectedPrefixes: string;
    private defaultProtectedPrefixes: string = '@fleetbase,fleetbase,@flb,@fleetbase-extension,@flb-extension';

    public constructor(config: Config, options: any) {
        this.config = Object.assign(config, config.auth['@fleetbase/verdaccio-fleetbase-auth']);
        this.logger = options.logger;
        this.fleetbaseClient = createFleetbaseClient(this.config);
        this.protectedPrefixes = getConfigValue('PROTECTED_PREFIXES', this.config) ?? '@fleetbase,fleetbase,@flb,@fleetbase-extension,@flb-extension';
    }

    public isNotProtectedPackage(packageName: string): boolean {
        const prefixes = this.protectedPrefixes.split(',');
        for (const prefix of prefixes) {
            if (packageName.startsWith(prefix)) {
                return false;
            }
        }
        return true;
    }

    public async authenticate(identity: string, password: string, callback: Callback): Promise<void> {
        this.logger.debug({ identity }, 'Auth::authenticate() - Authenticating user with identity: @{identity}');

        try {
            const response = await this.fleetbaseClient.post('auth/authenticate', { identity, password });
            this.logger.debug({ response: response.data }, 'Auth::authenticate() - Response from Fleetbase: @{response}');
            const { groups } = response.data;
            this.logger.debug({ groups: JSON.stringify(groups) }, 'Auth::authenticate() - Groups: @{groups}');

            callback(null, groups);
        } catch (error) {
            // Invalid credentials (or an unreachable Fleetbase API) must surface as 401, never 409.
            const errorMessage = this.extractErrorMessage(error, 'Authentication failed');
            this.logger.debug({ error: errorMessage }, 'Auth::authenticate() - Authentication failed with error: @{error}');
            callback(getUnauthorized(errorMessage));
        }
    }

    public async adduser(identity: string, password: string, callback: Callback): Promise<void> {
        // Never log the password or the issued token.
        this.logger.debug({ identity }, 'Auth::addUser() - Creating registry user with identity: @{identity}');
        try {
            await this.fleetbaseClient.post('auth/add-user', { identity, password });
            this.logger.debug({ identity }, 'Auth::addUser() - Registry user created for identity: @{identity}');

            callback(null, true);
        } catch (error) {
            const errorMessage = this.extractErrorMessage(error, 'Authentication failed for creating developer account');
            const status = this.extractClientErrorStatus(error) ?? HTTP_STATUS.UNAUTHORIZED;
            this.logger.debug({ error: errorMessage, status }, 'Auth::addUser() - Failed with error: @{error} (status @{status})');
            callback(getCode(status, errorMessage));
        }
    }

    /**
     * Prefer the message returned by the Fleetbase API, then the error's own message, then the fallback.
     */
    private extractErrorMessage(error: unknown, fallback: string): string {
        if (axios.isAxiosError(error)) {
            const data = error.response?.data as { message?: string; error?: string } | undefined;
            if (data && typeof data === 'object') {
                if (typeof data.message === 'string' && data.message) return data.message;
                if (typeof data.error === 'string' && data.error) return data.error;
            }
            return error.message || fallback;
        }
        return error instanceof Error && error.message ? error.message : fallback;
    }

    /**
     * Returns the upstream 4xx status when the Fleetbase API answered with one, otherwise undefined.
     */
    private extractClientErrorStatus(error: unknown): number | undefined {
        if (axios.isAxiosError(error) && error.response) {
            const status = error.response.status;
            if (status >= 400 && status < 500) return status;
        }
        return undefined;
    }

    public async allow_access(user: RemoteUser, pkg: (Config & PackageAccess) | (AllowAccess & PackageAccess), callback: AuthAccessCallback): Promise<void> {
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
            this.logger.debug(
                { packageName: pkg.name, identity: user.name, groups: user.groups },
                'Auth::allow_access() Request Params: { identity: @{identity}, package: @{packageName}, groups: @{groups} }'
            );
            const response = await this.fleetbaseClient.post('auth/check-access', { identity: user.name, package: pkg.name, groups: user.groups });
            this.logger.debug({ response: response.data }, 'Auth::allow_access() - Response from Fleetbase: @{response}');
            const { allowed } = response.data;
            this.logger.debug({ allowed }, 'Auth::allow_access() - Allowed: @{allowed}');

            callback(null, allowed);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Access denied';
            const err = getForbidden(errorMessage);
            this.logger.debug({ error: errorMessage }, 'Auth::allow_access() - Access not granted: @{error}');
            callback(err, false);
        }
    }

    public async allow_publish(user: RemoteUser, pkg: (Config & PackageAccess) | (AllowAccess & PackageAccess), callback: Callback): Promise<void> {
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
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Publish forbidden';
            const err = getForbidden(errorMessage);
            this.logger.debug({ error: errorMessage }, 'Auth::allow_publish() - Publish forbidden: @{error}');
            callback(err, false);
        }
    }
}
