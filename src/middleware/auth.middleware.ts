import prisma from '../config/prisma.js';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env.js';
import { UnauthorizedError, ForbiddenError } from './error.middleware.js';
import { UserRole } from '../config/constants.js';

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  fullName: string;
  updatedAt?: Date;
  version?: number;
  permissions?: string[];
  dealerId?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const authenticate = (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing or invalid Authorization header');
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, ENV.JWT_SECRET) as AuthUser;
    if (decoded.role === 'DEALER') {
      if (!decoded.dealerId) return next(new ForbiddenError());
      void prisma.user.findUnique({
        where: { id: decoded.id },
        select: { role: true, dealerId: true, updatedAt: true, dealer: { select: { status: true } } },
      }).then(user => {
        if (!user || user.role !== 'DEALER' || user.dealerId !== decoded.dealerId ||
            user.dealer?.status !== 'ACTIVE' || user.updatedAt.getTime() !== decoded.version) {
          return next(new UnauthorizedError('Phiên đại lý không còn hiệu lực'));
        }
        req.user = decoded;
        next();
      }).catch(next);
      return;
    }
    if (decoded.role === 'ADMIN') {
      req.user = decoded;
      return next();
    }
    void prisma.user.findUnique({
      where: { id: decoded.id },
      select: { role: true, updatedAt: true, permissions: true, dealerId: true },
    }).then(user => {
      if (!user || user.dealerId || user.role !== decoded.role ||
          (decoded.version !== user.updatedAt.getTime() && (decoded.version !== undefined || user.permissions !== null))) {
        return next(new UnauthorizedError('Quyền đã thay đổi. Vui lòng đăng nhập lại.'));
      }
      req.user = { ...decoded, permissions: Array.isArray(user.permissions) ? user.permissions.map(String) : undefined };
      next();
    }).catch(next);
  } catch (err) {
    throw new UnauthorizedError('Invalid or expired token');
  }
};

export const requireRoles = (...allowedRoles: string[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (req.user.role === UserRole.ADMIN) {
      return next(); // Admin has universal access
    }

    if (!allowedRoles.includes(req.user.role)) {
      throw new ForbiddenError(`Access denied. Required roles: ${allowedRoles.join(', ')}`);
    }

    next();
  };
};

// Custom staff grants replace the department default only on explicitly named actions.
export function requireAction(key: string, ...defaults: string[]) {
  const fallback = requireRoles(...defaults);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.permissions) {
      return req.user.permissions.includes(key) ? next() : next(new ForbiddenError());
    }
    return fallback(req, res, next);
  };
}

export const generateToken = (user: Omit<AuthUser, 'permissions'>): string => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      dealerId: user.dealerId,
      version: user.updatedAt?.getTime(),
    },
    ENV.JWT_SECRET,
    { expiresIn: '7d' }
  );
};

